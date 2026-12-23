import assert from 'node:assert/strict'
import test from 'node:test'

const { decodeOutline, decodeStepCards, exactDeckCount, writeLearningPathCards } = await import('../../src/services/client/learningPathContent.service.js')
const { redisClient } = await import('../../src/configs/redis.config.js')
redisClient.disconnect()

const oneDeck = {
  title: 'Gọi món', reason: 'Cần dùng ngay trong một tình huống', sourceLanguage: 'Tiếng Anh', targetLanguage: 'Tiếng Việt',
  steps: [{ title: 'Gọi món an toàn', objective: 'Hỏi thành phần trước khi gọi', topics: ['Dị ứng', 'Xác nhận'], cardCount: 6 }]
}
const brief = { goal: 'Gọi món tối nay', maxDecks: 30, proceed: true }

test('uses one deck for a narrow goal and does not confuse approximate and exact counts', () => {
  assert.equal(decodeOutline(oneDeck, brief).steps.length, 1)
  assert.equal(exactDeckCount({ goal: 'Tạo khoảng 6 bộ' }), null)
  assert.equal(exactDeckCount({ goal: 'Tạo đúng 6 bộ' }), 6)
  assert.equal(decodeOutline(oneDeck, { ...brief, exactDecks: 6 }), null)
  assert.equal(decodeOutline({ ...oneDeck, gaps: ['Tài liệu quá ngắn'] }, { ...brief, exactDecks: 6 }).steps.length, 1)
})

test('bounds questions and requires a quoted reference for each source-based deck', () => {
  const questions = ['Mục đích?', 'Trình độ?', 'Thời gian?']
  assert.deepEqual(decodeOutline({ questions }, { ...brief, proceed: false }), { questions: questions.slice(0, 2) })
  assert.equal(decodeOutline({ questions }, brief), null)
  assert.equal(decodeOutline(oneDeck, { ...brief, sourceText: 'Ghi chú' }), null)
  const step = { ...oneDeck.steps[0], sourceQuote: 'hỏi thành phần' }
  assert.ok(decodeOutline({ ...oneDeck, steps: [step] }, { ...brief, sourceText: 'Cần hỏi thành phần trước.' }))
})

test('keeps a short language goal to two decks and 24 cards unless the user sets an exact count', () => {
  const goal = 'Khoảng 6 bộ nếu cần để nói số phòng và hỏi giờ bằng tiếng Nhật, chỉ có hai ngày.'
  const input = { ...brief, goal }
  const steps = ['Số phòng', 'Hỏi giờ', 'Lời chào'].map((title) => ({
    title, objective: title, topics: [title], cardCount: 12
  }))
  assert.equal(decodeOutline({ ...oneDeck, steps }, input), null)
  assert.equal(decodeOutline({ ...oneDeck, steps: steps.slice(0, 2) }, input).steps.length, 2)
  assert.equal(decodeOutline({ ...oneDeck, steps: steps.slice(0, 2).map((step) => ({ ...step, cardCount: 13 })) }, input), null)
  assert.equal(decodeOutline({ ...oneDeck, steps }, { ...input, exactDecks: 3 }).steps.length, 3)
})

test('requires a separate allergy confirmation topic and a card that explicitly asks to check again', () => {
  const input = { ...brief, goal: 'Đi nhà hàng, gọi món và báo dị ứng bằng tiếng Anh' }
  assert.equal(decodeOutline(oneDeck, input), null)
  const step = { ...oneDeck.steps[0], topics: ['Báo dị ứng', 'Xác nhận lại món không chứa thành phần gây dị ứng'] }
  assert.ok(decodeOutline({ ...oneDeck, steps: [step] }, input))
  const notice = { front: 'Nói bạn dị ứng lạc', back: "I'm allergic to peanuts.", topic: 1 }
  const initialQuestion = { front: 'Món có lạc không?', back: 'Does this contain peanuts?', topic: 2 }
  const confirmation = { front: 'Xác nhận lại món không chứa lạc', back: 'Could you double-check that this dish does not contain peanuts?', topic: 2 }
  const context = { cards: [], fronts: [] }
  assert.deepEqual(decodeStepCards({ cards: [notice, initialQuestion] }, step, context).missing, [2])
  assert.deepEqual(decodeStepCards({ cards: [notice, initialQuestion, confirmation] }, step, context), {
    cards: [notice, confirmation], missing: []
  })
})

test('rejects the misleading answer that any right-side NULL after LEFT JOIN proves no match', () => {
  const step = { ...oneDeck.steps[0], topics: ['NULL từ LEFT JOIN'] }
  const front = 'Sau LEFT JOIN, cột của bảng phải hiện NULL nghĩa là gì?'
  const context = { cards: [], fronts: [] }
  const bad = { front, back: 'Không có bản ghi khớp ở bảng phải.', topic: 1 }
  const fixed = { ...bad, back: 'Một hàng đã khớp vẫn có thể chứa NULL ở cột cho phép NULL. Để xác định hàng không khớp, kiểm tra khóa chính NOT NULL của bảng phải.' }
  assert.deepEqual(decodeStepCards({ cards: [bad, fixed] }, step, context), { cards: [fixed], missing: [] })
})

test('rejects duplicate questions and fake quotes and reports gaps instead of padding the count', () => {
  const step = oneDeck.steps[0]
  const base = { front: 'Có lạc không?', back: 'Does it contain peanuts?', topic: 1, quote: 'lạc' }
  const result = decodeStepCards({ cards: [base, { ...base, front: 'CÓ LẠC không!' },
    { ...base, front: 'Xác nhận lần nữa?', topic: 2, quote: 'sữa' }] }, step, { source: 'Dị ứng lạc', cards: [], fronts: [] })
  assert.deepEqual(result.cards, [base])
  assert.deepEqual(result.missing, [2])
  assert.deepEqual(decodeStepCards({ cards: [base] }, step, { source: '', cards: [], fronts: [base.front] }).cards, [])
})

test('retains the card covering a missing topic even if the deck is already at capacity', () => {
  const step = { ...oneDeck.steps[0], cardCount: 3 }
  const cards = [
    { front: 'Hỏi dị ứng bằng câu nào?', back: 'Does it contain peanuts?', topic: 1 },
    { front: 'Nói bạn bị dị ứng', back: "I'm allergic to peanuts.", topic: 1 },
    { front: 'Món này có hạt không?', back: 'Does it contain nuts?', topic: 1 },
    { front: 'Xác nhận lần nữa', back: 'Please confirm that it has no peanuts.', topic: 2 }
  ]
  const result = decodeStepCards({ cards }, step, { cards: [], fronts: [] })
  assert.equal(result.cards.length, 3)
  assert.deepEqual(result.missing, [])
  assert.ok(result.cards.some(({ front }) => front === cards[3].front))
})

test('fills a missing topic without regenerating previously reviewed cards', async (t) => {
  t.mock.method(redisClient, 'eval', async () => 1)
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const request = JSON.parse(JSON.parse(body).messages[1].content)
    assert.deepEqual(request.missing, [{ number: 2, topic: 'Xác nhận' }])
    assert.equal(request.existing.length, 3)
    const content = JSON.stringify({ cards: [{ front: 'Xác nhận lại', back: 'Can you confirm?', topic: 2 }] })
    return { ok: true, json: async () => ({ choices: [{ message: { content } }] }) }
  })
  const names = ['FLASHCARD_AI_ENABLED', 'FLASHCARD_AI_URL', 'FLASHCARD_AI_KEY', 'FLASHCARD_AI_MODELS']
  const previous = new Map(names.map((name) => [name, process.env[name]]))
  t.after(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })
  Object.assign(process.env, {
    FLASHCARD_AI_ENABLED: 'true', FLASHCARD_AI_URL: 'https://model.example/v1/chat/completions',
    FLASHCARD_AI_KEY: 'test-key', FLASHCARD_AI_MODELS: 'test-model'
  })
  const step = { ...oneDeck.steps[0], id: 'step', cardCount: 3, missing: [2],
    cards: [1, 2, 3].map((index) => ({ front: `Câu hỏi ${index}`, back: `Đáp án ${index}`, topic: 1 })) }
  const result = await writeLearningPathCards({ input: brief, outline: oneDeck, steps: [step] }, step)
  assert.deepEqual(result.missing, [])
  assert.deepEqual(result.cards.map(({ front }) => front), ['Câu hỏi 1', 'Câu hỏi 2', 'Xác nhận lại'])
})
