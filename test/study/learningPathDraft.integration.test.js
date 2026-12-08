import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import mongoose from 'mongoose'

const uri = process.env.PUBLIC_STUDY_TEST_MONGO_URI

test('adaptive drafts are private, preserve good decks on failure and save idempotently', { skip: !uri }, async (t) => {
  assert.match(new URL(uri).pathname, /_test$/)
  const { redisClient } = await import('../../src/configs/redis.config.js')
  redisClient.disconnect()
  t.mock.method(redisClient, 'eval', async () => 1)
  Object.assign(process.env, {
    FLASHCARD_AI_ENABLED: 'true', FLASHCARD_AI_URL: 'https://provider.example.test/v1/chat/completions',
    FLASHCARD_AI_KEY: 'test-only', FLASHCARD_AI_MODELS: 'mock/model'
  })
  const service = await import('../../src/services/client/learningPathDraft.service.js')
  const { default: draftModel } = await import('../../src/models/learningPathDraft.model.js')
  const { default: pathModel } = await import('../../src/models/learningPath.model.js')
  const { deckModel } = await import('../../src/models/index.js')
  await mongoose.connect(uri)
  t.after(() => mongoose.disconnect())
  await Promise.all([draftModel.init(), pathModel.init()])
  const owner = new mongoose.Types.ObjectId()
  const visitor = new mongoose.Types.ObjectId()
  const requestId = randomUUID()
  const create = { requestId, goal: 'Ôn SQL tôi đã biết SELECT', maxDecks: 30, proceed: false, consent: true }
  let outage = true
  let modelCalls = 0
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    modelCalls += 1
    const input = JSON.parse(JSON.parse(options.body).messages[1].content)
    if (input.step?.title === 'JOIN' && outage) return { ok: false, status: 503 }
    const body = !input.proceed && !input.step ? { questions: ['Bạn cần ôn để làm gì?'] }
      : input.candidate ? { keep: input.candidate.map(({ index }) => index), add: [] }
      : input.step ? { cards: Array.from({ length: input.count }, (_, index) => ({
        front: `${input.step.title} question ${index + 1}`, back: `Answer ${index + 1}`, topic: 1
      })) } : {
        title: 'SQL phỏng vấn', reason: 'Luyện JOIN sau khi biết lọc bảng', sourceLanguage: 'Tiếng Việt', targetLanguage: 'Tiếng Việt',
        steps: ['Lọc', 'JOIN'].map((title, index) => ({ title, objective: title, topics: [title], cardCount: 3 + index }))
      }
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(body) } }] }) }
  })
  assert.equal((await service.createPathDraft(owner, create)).questions.length, 1)
  let draft = await service.createPathDraft(owner, { ...create, proceed: true })
  assert.equal((await service.createPathDraft(owner, { ...create, proceed: true }))._id.toString(), draft._id.toString())
  const id = draft._id.toString()
  await assert.rejects(service.readPathDraft(visitor, id), { statusCode: 404 })
  assert.equal((await service.listPathDrafts(visitor)).length, 0)
  assert.equal(await deckModel.countDocuments({ ownerId: owner }), 0)
  let jobs
  draft = await service.queuePathSteps(owner, id, { revision: draft.revision }, async (batch) => { jobs = batch })
  await Promise.all(jobs.map(service.runPathStep))
  draft = await service.readPathDraft(owner, id)
  assert.deepEqual(draft.steps.map(({ status }) => status), ['ready', 'failed'])
  outage = false
  const beforeRetry = modelCalls
  draft = await service.queuePathSteps(owner, id, { revision: draft.revision, stepId: draft.steps[1].id },
    async (batch) => { jobs = batch })
  assert.equal(jobs.length, 1)
  await service.runPathStep(jobs[0])
  assert.equal(modelCalls - beforeRetry, 2)
  draft = await service.readPathDraft(owner, id)
  assert.deepEqual(draft.steps.map(({ cards }) => cards.length), [3, 4])
  draft = await service.editPathCards(owner, id, draft.steps[0].id, {
    revision: draft.revision, cards: draft.steps[0].cards.map((card, i) => i === 0 ? { ...card, back: 'Edited answer' } : card)
  })
  const submission = {
    requestId, revision: draft.revision, title: draft.title, visibility: 'private',
    steps: draft.steps.map(({ id }) => ({ stepId: id }))
  }
  const first = await service.savePathDraft(owner, id, submission)
  const second = await service.savePathDraft(owner, id, submission)
  assert.equal(String(first._id), String(second._id))
  assert.equal(await deckModel.countDocuments({ ownerId: owner }), 2)
  assert.equal((await service.listPathDrafts(owner)).length, 0)
})
