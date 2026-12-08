import assert from 'node:assert/strict'
import test from 'node:test'

process.env.LOG_TO_FILE = 'false'
const { learningPathConcurrency, requestCards, requestStructured } = await import('../../src/services/client/flashcardAi.provider.js')
const { commitDraft, decodeCards, getDraft } = await import('../../src/services/client/flashcardAi.service.js')
const { redisClient } = await import('../../src/configs/redis.config.js')
const { deckModel, flashcardModel } = await import('../../src/models/index.js')
const { default: draftModel } = await import('../../src/models/flashcardDraft.model.js')
redisClient.disconnect()

const valid = { front: 'Mưa hình thành thế nào?', back: 'Hơi nước ngưng tụ.', sourceId: '1' }
const sections = [{ id: '1', text: 'Mưa hình thành khi hơi nước ngưng tụ.' }]
const decode = (body) => decodeCards(body, 10, sections, false)

test('keeps valid short results and drops model-invented citations', () => {
  assert.deepEqual(decode({ cards: [valid, { ...valid, sourceId: '8' }, { front: 'Trống' }] }),
    [{ ...valid, example: '' }])
})

test('only falls back to a configured route when rate limited', async () => {
  Object.assign(process.env, {
    FLASHCARD_AI_ENABLED: 'true',
    FLASHCARD_AI_URL: 'https://router.example/v1/chat/completions',
    FLASHCARD_AI_KEY: 'test-key',
    FLASHCARD_AI_MODELS: 'free/primary,free/backup,extra'
  })
  const used = []
  const cards = await requestCards('Make cards', { sections }, decode, async (_url, init) => {
    const request = JSON.parse(init.body)
    assert.equal(request.stream, false)
    used.push(request.model)
    if (used.length === 1) return { ok: false, status: 429 }
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ cards: [valid] }) } }] }) }
  })
  assert.deepEqual(used, ['free/primary', 'free/backup'])
  assert.equal(cards.length, 1)
  process.env.FLASHCARD_AI_ENABLED = 'false'
  await assert.rejects(requestCards('', {}, decode, () => assert.fail('Disabled AI contacted provider')), { statusCode: 503 })
})

test('a retry after a partial save reuses the same card IDs and a completed receipt', async (t) => {
  const deckId = '000000000000000000000001'
  const ownerId = '000000000000000000000002'
  const draftId = '000000000000000000000003'
  const card = {
    ...valid, id: '000000000000000000000004', example: 'Example', ipa: '/a/'
  }
  const draft = { payload: { count: 1, options: { type: 'qa' }, sections, cards: [card] } }
  const saved = new Map()
  let attempts = 0
  t.mock.method(redisClient, 'set', async () => 'OK')
  t.mock.method(redisClient, 'eval', async () => 1)
  t.mock.method(deckModel, 'findOne', async () => ({ _id: deckId }))
  t.mock.method(deckModel, 'updateOne', async () => {})
  t.mock.method(draftModel, 'findOne', (filter) => ({
    lean: async () => filter._id === draftId && filter.ownerId === ownerId && filter.deckId === deckId
      ? structuredClone(draft)
      : null
  }))
  t.mock.method(draftModel, 'findOneAndUpdate', (_filter, update) => ({
    lean: async () => {
      draft.commit = update.$set.commit
      draft.submissionHash = update.$set.submissionHash
      return structuredClone(draft)
    }
  }))
  t.mock.method(draftModel, 'updateOne', async (_filter, update) => { draft.receipt = update.$set.receipt })
  t.mock.method(flashcardModel, 'find', () => ({ select: () => ({ lean: async () => [] }) }))
  t.mock.method(flashcardModel, 'countDocuments', async () => saved.size)
  t.mock.method(flashcardModel, 'bulkWrite', async ([{ updateOne }]) => {
    const id = String(updateOne.filter._id)
    if (!saved.has(id)) saved.set(id, updateOne.update.$setOnInsert)
    if (++attempts === 1) throw new Error('Connection interrupted')
  })

  const initial = await getDraft(deckId, ownerId, draftId)
  assert.equal(initial.cards[0].source.excerpt, sections[0].text)
  assert.equal(initial.submission, undefined)
  await assert.rejects(getDraft(deckId, '000000000000000000000005', draftId), { statusCode: 404 })

  await assert.rejects(commitDraft(deckId, ownerId, draftId, [card]), /Connection interrupted/)
  const resumed = await getDraft(deckId, ownerId, draftId)
  assert.deepEqual(resumed.submission, [{ id: card.id, front: card.front, back: card.back, example: card.example, ipa: card.ipa }])
  const changed = [{ ...card, back: 'New submission' }]
  await assert.rejects(commitDraft(deckId, ownerId, draftId, changed), { statusCode: 409 })
  const receipt = await commitDraft(deckId, ownerId, draftId, [card])
  await assert.rejects(commitDraft(deckId, ownerId, draftId, changed), { statusCode: 409 })
  assert.deepEqual(receipt, { imported: 1, cardIds: [card.id] })
  assert.deepEqual(await commitDraft(deckId, ownerId, draftId, [card]), receipt)
  assert.deepEqual(await getDraft(deckId, ownerId, draftId), { draftId, receipt })
  assert.equal(saved.size, 1)
  assert.equal(saved.get(card.id).back, valid.back)
  assert.equal(saved.get(card.id).ipa, '/a/')
  assert.equal(saved.get(card.id).sourceExcerpt.excerpt, sections[0].text)
  assert.equal(attempts, 2)
})

test('charges a budget unit per router request including a fallback', async (t) => {
  const config = {
    FLASHCARD_AI_ENABLED: 'true',
    FLASHCARD_AI_URL: 'https://router.example/v1/chat/completions',
    FLASHCARD_AI_KEY: 'test-key',
    FLASHCARD_AI_MODELS: 'free/primary,free/backup',
    FLASHCARD_AI_DAILY_REQUEST_LIMIT: '1'
  }
  const original = Object.fromEntries(Object.keys(config).map((name) => [name, process.env[name]]))
  Object.assign(process.env, config)
  t.after(() => {
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })
  let reservations = 0
  t.mock.method(redisClient, 'eval', async (_script, keys, key, limit) => {
    assert.equal(keys, 1)
    assert.match(key, /^rl:flashcard-ai:global:\d{4}-\d{2}-\d{2}$/)
    assert.equal(limit, 1)
    return Number(++reservations === 1)
  })
  const used = []
  await assert.rejects(requestCards('', {}, decode, async (_url, init) => {
    used.push(JSON.parse(init.body).model)
    return { ok: false, status: 503 }
  }), { statusCode: 429 })
  assert.deepEqual(used, ['free/primary'])
  assert.equal(reservations, 2)
})

test('counts a generated example only when it meets the requested constraints', () => {
  const input = { cards: [valid, { ...valid, example: ' ' }, { ...valid, example: 'x'.repeat(501) }, { ...valid, example: 'Rain forms.' }] }
  assert.deepEqual(decodeCards(input, 10, sections, true), [{ ...valid, example: 'Rain forms.' }])
})

test('excludes educational text from request and Mongo debug logs', async () => {
  const { formatRequestBody, formatMongoDebug } = await import('../../src/utils/flashcardAiRequest.js')
  const marker = 'test-private-study-notes'
  assert.equal(formatRequestBody({ originalUrl: '/api/v1/decks/abc/cards/ai-drafts/xyz/commit', body: { text: marker } }), '[redacted]')
  for (const collection of ['flashcarddrafts', 'flashcards']) {
    assert.equal(formatMongoDebug(collection, 'insertOne', [{ text: marker }]), 'MongoDB ' + collection + '.insertOne')
  }
})


test('CSV import and AI save share the same capacity check when a deck has one space left', async (t) => {
  const { default: flashcardService } = await import('../../src/services/client/flashcard.service.js')
  const deckId = 'aaaaaaaaaaaaaaaaaaaaaaaa'
  const ownerId = 'bbbbbbbbbbbbbbbbbbbbbbbb'
  const draftId = 'cccccccccccccccccccccccc'
  const card = { ...valid, id: 'dddddddddddddddddddddddd' }
  const draft = { payload: { sections, cards: [card] } }
  let lock
  let saved = false
  const writing = Promise.withResolvers()
  const finishWrite = Promise.withResolvers()
  t.mock.method(redisClient, 'set', async (key) => {
    if (lock === key) return null
    lock = key
    return 'OK'
  })
  t.mock.method(redisClient, 'eval', async () => { lock = null })
  t.mock.method(deckModel, 'findOne', async () => ({ _id: deckId, cardCount: 499 }))
  t.mock.method(deckModel, 'updateOne', async () => {})
  t.mock.method(draftModel, 'findOne', () => ({ lean: async () => draft }))
  t.mock.method(draftModel, 'findOneAndUpdate', (_filter, { $set }) => ({ lean: async () => ({ ...draft, ...$set }) }))
  t.mock.method(draftModel, 'updateOne', async () => {})
  const existing = Array.from({ length: 499 }, (_, sortOrder) => ({ front: 'old', back: 'old', sortOrder }))
  t.mock.method(flashcardModel, 'find', () => ({ select: () => ({ lean: async () => existing }) }))
  t.mock.method(flashcardModel, 'countDocuments', async ({ _id }) => _id ? Number(saved) : 499 + Number(saved))
  t.mock.method(flashcardModel, 'bulkWrite', async () => {
    writing.resolve()
    await finishWrite.promise
    saved = true
  })
  t.mock.method(flashcardModel, 'insertMany', () => assert.fail('CSV wrote past capacity'))

  const csv = { rawText: 'Question,Answer', columnMapping: { front: 0, back: 1 }, options: { hasHeader: false } }
  const committing = commitDraft(deckId, ownerId, draftId, [card])
  await Promise.race([writing.promise, committing])
  try {
    await assert.rejects(flashcardService.importCards(deckId.toUpperCase(), ownerId, csv), { statusCode: 423 })
  } finally {
    finishWrite.resolve()
  }
  assert.equal((await committing).imported, 1)
  await assert.rejects(flashcardService.importCards(deckId, ownerId, csv), { statusCode: 422 })
})


test('falls back on a timeout including a timeout while reading the response body', async () => {
  Object.assign(process.env, {
    FLASHCARD_AI_ENABLED: 'true',
    FLASHCARD_AI_URL: 'https://router.example/v1/chat/completions',
    FLASHCARD_AI_KEY: 'test-key',
    FLASHCARD_AI_MODELS: 'free/primary,free/backup'
  })
  try {
    for (const duringBody of [false, true]) {
      const used = []
      const timeout = new DOMException('Timed out', duringBody ? 'AbortError' : 'TimeoutError')
      const cards = await requestCards('Make cards', { sections }, decode, async (_url, init) => {
        used.push(JSON.parse(init.body).model)
        if (used.length === 1) {
          if (!duringBody) throw timeout
          return { ok: true, json: async () => { throw timeout } }
        }
        return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ cards: [valid] }) } }] }) }
      })
      assert.deepEqual(used, ['free/primary', 'free/backup'])
      assert.equal(cards.length, 1)
    }
    const calls = []
    await assert.rejects(requestCards('Make cards', { sections }, decode, async (_url, init) => {
      calls.push(JSON.parse(init.body).model)
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'invalid JSON' } }] }) }
    }), { statusCode: 503 })
    assert.deepEqual(calls, ['free/primary'])
  } finally {
    process.env.FLASHCARD_AI_ENABLED = 'false'
  }
})

test('retries a timed out Muse path request once and accepts a fenced JSON response', async (t) => {
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    assert.equal(ms, 90000)
    return new AbortController().signal
  })
  Object.assign(process.env, {
    FLASHCARD_AI_ENABLED: 'true',
    FLASHCARD_AI_URL: 'https://muse.example/v1/chat/completions',
    FLASHCARD_AI_KEY: 'test-key',
    FLASHCARD_AI_MODELS: 'muse-spark-1.3'
  })
  try {
    assert.equal(learningPathConcurrency(), 1)
    const used = []
    const result = await requestStructured('Make a path', {}, (body) => body, {
      learningPath: true,
      fetchResult: async (_url, init) => {
        used.push(JSON.parse(init.body).model)
        if (used.length === 1) throw new DOMException('Timed out', 'TimeoutError')
        const content = '```json\n{"title":"Test"}\n```'
        return { ok: true, json: async () => ({ choices: [{ message: { content } }] }) }
      }
    })
    assert.deepEqual(used, ['muse-spark-1.3', 'muse-spark-1.3'])
    assert.deepEqual(result, { title: 'Test' })
  } finally {
    process.env.FLASHCARD_AI_ENABLED = 'false'
  }
})

test('allows 90 seconds for Muse OCR and reports an image-specific timeout', async (t) => {
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    assert.equal(ms, 90000)
    return new AbortController().signal
  })
  Object.assign(process.env, {
    FLASHCARD_AI_ENABLED: 'true',
    FLASHCARD_AI_URL: 'https://muse.example/v1/chat/completions',
    FLASHCARD_AI_KEY: 'test-key',
    FLASHCARD_AI_MODELS: 'muse-spark-1.3',
    FLASHCARD_AI_VISION_MODEL: 'muse-spark-1.3'
  })
  try {
    await assert.rejects(requestStructured('Read an image', {}, (body) => body, {
      imageUrl: 'data:image/png;base64,eA==',
      fetchResult: async () => { throw new DOMException('Timed out', 'TimeoutError') }
    }), {
      statusCode: 503,
      message: 'Kết nối tới dịch vụ đọc ảnh bị gián đoạn. Hãy thử lại ảnh này.'
    })
  } finally {
    process.env.FLASHCARD_AI_ENABLED = 'false'
    delete process.env.FLASHCARD_AI_VISION_MODEL
  }
})
