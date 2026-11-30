import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'

export const dictionaryKey = (value) => value.normalize('NFC').trim().toLowerCase().replace(/\s+/gu, ' ')

const directions = ['en-vi', 'vi-en']
const dictionarySources = ['thichhoc', 'panlex', 'quiz-learning']
let cached

export const availableDirections = () => process.env.FLASHCARD_DICTIONARY_JSONL
  ? directions.filter((direction) => (process.env.FLASHCARD_DICTIONARY_DIRECTIONS || '').split(',').includes(direction))
  : []

export async function buildDictionary(path) {
  const index = { 'en-vi': new Map(), 'vi-en': new Map(), sources: new Set(), forms: new Map() }
  const lines = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity })
  for await (const line of lines) {
    if (!line.trim()) continue
    const entry = JSON.parse(line)
    if (entry.lang_code !== 'en' || !entry.word || !Array.isArray(entry.translations)) continue
    const ipa = entry.sounds?.find((sound) => sound.ipa)?.ipa
    const source = dictionarySources.includes(entry.dictionarySource) ? entry.dictionarySource : 'kaikki'
    if (source === 'thichhoc' && Array.isArray(entry.lookupForms)) {
      const headword = { key: dictionaryKey(entry.word), partOfSpeech: entry.pos }
      for (const form of entry.lookupForms) {
        const key = typeof form === 'string' ? dictionaryKey(form) : ''
        if (!key || key === headword.key) continue
        const candidates = index.forms.get(key) ?? []
        candidates.push(headword)
        index.forms.set(key, candidates)
      }
    }
    for (const translation of entry.translations) {
      if ((translation.lang_code ?? translation.code) !== 'vi' || !translation.word) continue
      index.sources.add(source)
      const result = {
        english: entry.word,
        vietnamese: translation.word,
        partOfSpeech: entry.pos,
        sense: translation.sense,
        ipa,
        source,
        attestations: entry.attestations
      }
      for (const [direction, word] of [['en-vi', result.english], ['vi-en', result.vietnamese]]) {
        const key = dictionaryKey(word)
        const matches = index[direction].get(key) ?? []
        if (!matches.some((item) => item.english === result.english && item.vietnamese === result.vietnamese &&
          item.sense === result.sense && item.partOfSpeech === result.partOfSpeech && item.source === result.source)) {
          matches.push(result)
          index[direction].set(key, matches)
        }
      }
    }
  }
  return index
}

function distinctTerms(matches, direction) {
  const seen = new Set()
  const unique = []
  const otherSenses = []
  for (const match of matches) {
    const term = dictionaryKey(direction === 'en-vi' ? match.vietnamese : match.english)
    if (seen.has(term)) otherSenses.push(match)
    else {
      seen.add(term)
      unique.push(match)
    }
  }
  return unique.concat(otherSenses)
}

function rankSenses(matches, direction) {
  const glossary = matches.filter((match) => match.source === 'quiz-learning')
  const primary = distinctTerms(matches.filter((match) => match.source !== 'panlex' && match.source !== 'quiz-learning'), direction)
  const supplemental = distinctTerms(matches.filter((match) => match.source === 'panlex'), direction)
  const confirmed = supplemental.find((match) => match.attestations >= 3)
  return distinctTerms([
    ...glossary,
    ...primary.slice(0, 2),
    ...(confirmed ? [confirmed] : []),
    ...primary.slice(2),
    ...supplemental.filter((match) => match !== confirmed)
  ], direction)
}

export function rankTranslations(matches, direction) {
  const direct = rankSenses(matches.filter((match) => !match.lookupForm), direction)
  const base = rankSenses(matches.filter((match) => match.lookupForm), direction)
  if (!base.length || !direct.length) return base.length ? base : direct
  const first = direct[0].source === 'quiz-learning' ? direct[0] : base[0]
  const second = first === direct[0] ? base[0] : direct[0]
  return distinctTerms([first, second, ...base.slice(1), ...direct.slice(1)], direction)
}

function loadDictionary() {
  cached ??= buildDictionary(process.env.FLASHCARD_DICTIONARY_JSONL).then((index) => ({
    ...createDictionarySearch(index),
    sources: [...index.sources]
  })).catch((error) => {
    cached = undefined
    throw error
  })
  return cached
}

export function warmDictionary() {
  if (availableDirections().length) void loadDictionary().catch(() => {})
}

function prefixKeys(keys, prefix, limit) {
  let low = 0
  let high = keys.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (keys[middle] < prefix) low = middle + 1
    else high = middle
  }
  const candidates = []
  for (let i = low; i < keys.length && candidates.length < limit && keys[i].startsWith(prefix); i++) {
    candidates.push(keys[i])
  }
  return candidates
}

export function suggestTranslations(index, keys, query, direction, lookup = (key) => index.get(key)) {
  const exact = lookup(query)
  const opposite = direction === 'en-vi' ? 'vietnamese' : 'english'
  if (exact) {
    const seen = new Set()
    return rankTranslations(exact, direction).filter((match) => {
      const word = dictionaryKey(match[opposite])
      if (seen.has(word)) return false
      seen.add(word)
      return true
    }).slice(0, 3)
  }
  if (query.length < 3) return []

  const candidates = prefixKeys(keys, query, 32)
  const matches = []
  const seen = new Set()
  for (const key of candidates.sort((a, b) => a.length - b.length)) {
    const match = rankTranslations(lookup(key) ?? [], direction)[0]
    if (!match) continue
    const term = dictionaryKey(direction === 'en-vi' ? match.english : match.vietnamese)
    if (seen.has(term)) continue
    seen.add(term)
    matches.push(match)
    if (matches.length === 3) break
  }
  return matches
}

const withoutHyphens = (key) => key.replace(/\s*[-‐‑]\s*/gu, ' ')
const withoutTones = (key) => key.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gu, 'd')

function indexAliases(index, normalize) {
  const aliases = new Map()
  for (const word of index.keys()) {
    const key = normalize(word)
    if (key === word) continue
    const terms = aliases.get(key) ?? []
    terms.push(word)
    aliases.set(key, terms)
  }
  return aliases
}

export function createDictionarySearch(index) {
  const english = index['en-vi']
  const vietnamese = index['vi-en']
  const englishAliases = indexAliases(english, withoutHyphens)
  const vietnameseAliases = indexAliases(vietnamese, withoutTones)
  const englishKeys = [...new Set([...english.keys(), ...englishAliases.keys()])].sort()
  const vietnameseKeys = [...vietnamese.keys()].sort()
  const unaccentedKeys = [...vietnameseAliases.keys()].sort()

  function findEnglish(key) {
    const exact = english.get(key)
    const forms = index.forms.get(key)?.flatMap(({ key: headword, partOfSpeech }) =>
      (english.get(headword) ?? []).filter((entry) => entry.partOfSpeech === partOfSpeech)
        .map((entry) => ({ ...entry, lookupForm: key })))
    if (forms?.length) return [...(exact ?? []), ...forms]
    if (exact) return exact

    const normalized = withoutHyphens(key)
    const hyphenations = englishAliases.get(normalized)
    const unhyphenated = normalized !== key ? english.get(normalized) : undefined
    if (hyphenations || unhyphenated) {
      return [...(unhyphenated ?? []), ...(hyphenations ?? []).flatMap((word) => english.get(word))]
    }
  }

  function findVietnameseWithoutTones(key) {
    return vietnameseAliases.get(key)?.flatMap((word) => vietnamese.get(word))
  }

  function find(query, direction, { suggest = false, allowVariants = false } = {}) {
    const key = dictionaryKey(query)
    const words = index[direction]
    if (!allowVariants) return rankTranslations(words.get(key) ?? [], direction).slice(0, 10)

    if (direction === 'en-vi') {
      if (suggest) return suggestTranslations(english, englishKeys, key, direction, findEnglish)
      return rankTranslations(findEnglish(key) ?? [], direction).slice(0, 10)
    }
    if (suggest) {
      const accented = suggestTranslations(vietnamese, vietnameseKeys, key, direction)
      if (accented.length) return accented
      return suggestTranslations(vietnamese, unaccentedKeys, withoutTones(key), direction, findVietnameseWithoutTones)
    }
    return rankTranslations(vietnamese.get(key) ?? findVietnameseWithoutTones(withoutTones(key)) ?? [], direction).slice(0, 10)
  }

  function findPhrases(query, direction) {
    if (direction !== 'en-vi') return []
    const key = dictionaryKey(query)
    if (!findEnglish(key)?.length) return []

    const prefix = withoutHyphens(key) + ' '
    const phrases = new Map()
    for (const candidate of prefixKeys(englishKeys, prefix, 80)) {
      const sense = rankTranslations(findEnglish(candidate) ?? [], direction)[0]
      if (!sense || sense.lookupForm) continue
      const weak = sense.source === 'panlex' && !(sense.attestations >= 3)
      if (weak) continue
      const word = withoutHyphens(dictionaryKey(sense.english))
      if (!word.startsWith(prefix)) continue
      const sameMeaning = (entry) => entry.source !== sense.source &&
        dictionaryKey(entry.vietnamese) === dictionaryKey(sense.vietnamese)
      const supported = english.get(dictionaryKey(sense.english))?.some(sameMeaning)
      const priority = sense.source === 'quiz-learning' ? 0 : supported ? 1 : 2
      if (!phrases.has(word) || phrases.get(word).priority > priority) {
        phrases.set(word, { word, sense, priority })
      }
    }
    return [...phrases.values()]
      .sort((a, b) => a.priority - b.priority || a.word.length - b.word.length)
      .slice(0, 4)
      .map(({ sense }) => sense)
  }

  return { find, findPhrases }
}

export async function findTranslations(query, direction, options) {
  if (!availableDirections().includes(direction)) return null
  const { find, findPhrases, sources } = await loadDictionary()
  const matches = find(query, direction, options)
  const publicMatch = ({ attestations, ...match }) => match
  return {
    matches: matches.map(publicMatch),
    ...(options?.allowVariants && { phrases: findPhrases(query, direction).map(publicMatch) }),
    sources,
    snapshot: process.env.FLASHCARD_DICTIONARY_VERSION || ''
  }
}
