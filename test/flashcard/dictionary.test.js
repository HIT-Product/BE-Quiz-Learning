import assert from 'node:assert/strict'
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { buildDictionary, createDictionarySearch, dictionaryKey, rankTranslations, suggestTranslations } from '../../src/services/client/flashcardDictionary.service.js'

test('preserves independent senses and finds accented terms in reverse', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'quiz-dictionary-test-'))
  try {
    const file = join(dir, 'dictionary.jsonl')
    await writeFile(file, JSON.stringify({
      word: 'bank', lang_code: 'en', pos: 'noun', sounds: [{ ipa: '/bæŋk/' }],
      dictionarySource: 'thichhoc', lookupForms: ['banks'],
      translations: [
        { code: 'vi', word: 'ngân hàng', sense: 'financial institution' },
        { lang_code: 'vi', word: 'bờ sông', sense: 'river edge' },
        { code: 'fr', word: 'banque' }
      ]
    }))
    const index = await buildDictionary(file)
    const senses = index['en-vi'].get('bank')
    assert.deepEqual(senses.map(({ vietnamese }) => vietnamese), ['ngân hàng', 'bờ sông'])
    assert.equal(index['vi-en'].get(dictionaryKey(' BỜ  SÔNG '.normalize('NFD')))[0].english, 'bank')
    assert.equal(senses[1].ipa, '/bæŋk/')
    assert.equal(index['vi-en'].has('banque'), false)
    const laterSense = { ...senses[0], sense: 'bank building' }
    const ranked = rankTranslations([senses[0], laterSense, senses[1]], 'en-vi')
    assert.deepEqual(ranked, [...senses, laterSense])
    const english = new Map([['bank', [...senses, laterSense]], ['bank account', [
      { english: 'bank account', vietnamese: 'tài khoản ngân hàng' }
    ]]])
    const keys = [...english.keys()].sort()
    assert.deepEqual(suggestTranslations(english, keys, 'bank', 'en-vi'), senses)
    assert.equal(suggestTranslations(english, keys, 'bank acc', 'en-vi')[0].english, 'bank account')
    assert.deepEqual(suggestTranslations(english, keys, 'ba', 'en-vi'), [])
    assert.deepEqual(suggestTranslations(english, keys, 'banana', 'en-vi'), [])
    const reverse = index['vi-en']
    assert.equal(suggestTranslations(reverse, [...reverse.keys()].sort(), 'bờ s', 'vi-en')[0].english, 'bank')
    index['en-vi'].set('hot-air balloon', [{ english: 'hot-air balloon', vietnamese: 'khinh khí cầu' }])
    index['en-vi'].set('banks', [{ english: 'banks', vietnamese: 'những bờ sông' }])
    for (const [english, vietnamese, source, attestations] of [
      ['bank account', 'tài khoản ngân hàng', 'thichhoc'],
      ['bank loan', 'khoản vay ngân hàng', 'quiz-learning'],
      ['bank note', 'tiền giấy', 'kaikki'],
      ['bank-note', 'tiền giấy', 'kaikki'],
      ['bank card', 'thẻ ngân hàng', 'panlex', 1],
      ['banknote', 'tờ bạc', 'kaikki'],
      ['bank address', 'địa chỉ ngân hàng', 'panlex', 3]
    ]) {
      index['en-vi'].set(english, [{ english, vietnamese, source, attestations }])
    }
    const search = createDictionarySearch(index)
    assert.deepEqual(search.findPhrases(' BANK ', 'en-vi').map((item) => item.english),
      ['bank loan', 'bank note', 'bank account', 'bank address'])
    assert.deepEqual(search.findPhrases('ban', 'en-vi'), [])
    assert.deepEqual(search.findPhrases('ngân hàng', 'vi-en'), [])
    const lookup = { allowVariants: true, suggest: true }
    assert.equal(search.find('BANKS', 'en-vi', lookup)[0].english, 'bank')
    assert.equal(search.find('BANKS', 'en-vi', lookup)[0].lookupForm, 'banks')
    assert.equal(search.find('banks', 'en-vi', lookup)[1].english, 'banks')
    assert.equal(search.find('banks', 'en-vi')[0].english, 'banks')
    assert.equal(search.find('hot air ball', 'en-vi', lookup)[0].english, 'hot-air balloon')
    assert.equal(search.find('bo song', 'vi-en', lookup)[0].vietnamese, 'bờ sông')
    const glossary = { ...senses[1], source: 'quiz-learning' }
    assert.equal(rankTranslations([...senses, glossary], 'en-vi')[0], glossary)
    const additional = { ...senses[1], vietnamese: 'bờ hồ' }
    const attested = { ...senses[1], vietnamese: 'nhà băng', source: 'panlex', attestations: 3 }
    const weak = { ...senses[1], vietnamese: 'bờ', source: 'panlex', attestations: 1 }
    assert.deepEqual(rankTranslations([...senses, additional, weak, attested], 'en-vi'),
      [...senses, attested, additional, weak])
  } finally {
    await rm(join(dir, 'dictionary.jsonl'), { force: true })
    await rmdir(dir)
  }
})
