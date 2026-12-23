import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import cookieParser from 'cookie-parser'
import express from 'express'
import mongoose from 'mongoose'
import { cardProgressModel, deckModel, flashcardModel, roomParticipantModel, sessionModel, studyRoomModel } from '../../src/models/index.js'
import { jwtUtils } from '../../src/utils/index.js'

const uri = process.env.PUBLIC_STUDY_TEST_MONGO_URI
test('public study preserves identity, progress, result and shared room round in MongoDB', { skip: !uri }, async (t) => {
  assert.match(new URL(uri).pathname, /_test$/)
  const [{ default: studyRouter }, { default: quizRouter }, { default: learnRouter }, { default: roomQuizService }] =
    await Promise.all([
      import('../../src/routers/client/study.route.js'),
      import('../../src/routers/client/quiz.route.js'),
      import('../../src/routers/client/learn.route.js'),
      import('../../src/services/client/roomQuiz.service.js')
    ])
  await mongoose.connect(uri)
  t.after(() => mongoose.disconnect())

  const ownerId = new mongoose.Types.ObjectId()
  const userId = new mongoose.Types.ObjectId()
  const deck = await deckModel.create({ ownerId, title: 'Public study test', visibility: 'public', cardCount: 8 })
  const cards = await flashcardModel.create(Array.from({ length: 8 }, (_, i) => ({
    deckId: deck.id, front: `Question ${i}`, back: `Answer ${i}`
  })))
  const account = await sessionModel.create({ userId, tokenHash: 'test', expiresAt: new Date(Date.now() + 60_000) })
  const token = jwtUtils.generateAccessToken({ _id: userId }, account.id)
  const room = await studyRoomModel.create({ hostId: ownerId, title: 'Public study test', roomCode: deck.id })
  await roomParticipantModel.create([{ roomId: room.id, userId: ownerId, role: 'host' }, {
    roomId: room.id, userId, role: 'member'
  }])

  const app = express()
  app.use(express.json(), cookieParser())
  app.use('/decks/:deckId/study', studyRouter)
  app.use('/decks/:deckId/quiz', quizRouter)
  app.use('/decks/:deckId/learn', learnRouter)
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error)
    res.status(error.statusCode ?? 500).json({ message: error.message })
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const path = `http://127.0.0.1:${server.address().port}/decks/${deck.id}`
  let cookie
  async function call(endpoint, { body, signedIn = false, anonymous = false, method } = {}) {
    const headers = { 'Content-Type': 'application/json' }
    if (cookie && !anonymous) headers.Cookie = cookie
    if (signedIn) headers.Authorization = `Bearer ${token}`
    const res = await fetch(path + endpoint, {
      method: method ?? (body ? 'POST' : 'GET'), headers, body: body && JSON.stringify(body)
    })
    if (!anonymous && !signedIn && res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0]
    const json = res.status === 204 ? null : await res.json()
    return { status: res.status, data: json?.data ?? json, setCookie: res.headers.has('set-cookie') }
  }

  const peek = await call('/study?peek=1')
  assert.equal(peek.status, 200)
  assert.equal(peek.setCookie, false)
  assert.equal(peek.data.cards.length, 8)
  assert.deepEqual(peek.data.summary, { total: 8, new: 8, learning: 0, remembered: 0 })

  const deckInfo = await call('/study/deck')
  assert.equal(deckInfo.status, 200)
  const guestId = deckInfo.data.learnerId
  const study = await call('/study')
  assert.equal(study.data.cards.length, 8)
  const review = await call(`/study/cards/${cards[7].id}/review`, { body: { remembered: true } })
  assert.equal(review.status, 200, JSON.stringify(review.data))
  assert.ok(review.data.nextReviewAt)
  assert.ok(review.data.guestExpiresAt)
  assert.equal((await call('/study?peek=1')).data.summary.remembered, 1)

  const learn = await call('/learn/session', { body: { mode: 'master' } })
  assert.equal(learn.status, 200, JSON.stringify(learn.data))
  assert.equal((await call('/learn/session')).status, 200)

  const generated = await call('/quiz', { body: { types: ['written'], limit: 8 } })
  const { attemptId, questions } = generated.data
  assert.equal(questions.length, 8)
  assert.ok(questions.every((question) => !Object.hasOwn(question, 'correctAnswer')))
  assert.equal((await call(`/quiz/attempts/${attemptId}/open`, { anonymous: true })).status, 404)
  const payload = { attemptId, answers: [{ questionId: questions[0].questionId, selectedAnswer: 'Wrong' }] }
  const submissions = await Promise.all([
    call('/quiz/submit', { body: payload }),
    call('/quiz/submit', { body: payload })
  ])
  assert.ok(submissions.every((item) => item.status === 201), JSON.stringify(submissions))
  assert.equal((await call(`/quiz/attempts/${attemptId}`)).data.answers.length, 8)
  const guestReviews = await cardProgressModel.find({ userId: guestId })
  assert.equal(guestReviews.reduce((sum, item) => sum + item.reviewCount, 0), 9)

  const claim = await call('/study/claim', { body: {}, signedIn: true })
  assert.equal(claim.data.guestId, guestId)
  assert.equal((await call('/study/claim', { body: {}, signedIn: true })).status, 200)
  assert.equal((await call(`/quiz/attempts/${attemptId}`, { signedIn: true })).status, 200)
  assert.equal((await call('/learn/session', { signedIn: true })).status, 200)
  assert.equal(await cardProgressModel.countDocuments({ userId }), 8)

  const star = await call(`/study/cards/${cards[0].id}/star`, {
    method: 'PUT', body: { starred: true }, signedIn: true
  })
  assert.equal(star.status, 200)
  assert.equal((await call('/study?filter=starred', { signedIn: true })).data.cards.length, 1)
  assert.equal((await call('/study?filter=starred', { anonymous: true })).data.cards.length, 0)

  const group = await roomQuizService.start(room.id, ownerId, { deckId: deck.id })
  const memberView = await roomQuizService.get(room.id, userId)
  assert.deepEqual(memberView.questions, group.questions)
  const roundId = String(group.id)
  await Promise.all([
    roomQuizService.submit(room.id, userId, { roundId, answers: [] }),
    roomQuizService.submit(room.id, userId, { roundId, answers: [] })
  ])
  const groupResult = await roomQuizService.end(room.id, ownerId, { roundId })
  assert.equal(groupResult.completed, 1)
  assert.equal(groupResult.missed.length, 3)
  const retry = await roomQuizService.start(room.id, ownerId, { retryRoundId: roundId })
  assert.equal(retry.questions.length, 3)

  await deck.updateOne({ visibility: 'private' })
  assert.equal((await call(`/quiz/attempts/${attemptId}`, { signedIn: true })).status, 404)
  assert.equal((await call('/study')).status, 404)
  assert.equal((await call('/study?peek=1', { anonymous: true })).status, 404)

  await deck.updateOne({ visibility: 'public' })
  await flashcardModel.deleteMany({ deckId: deck._id, _id: { $ne: cards[0]._id } })
  const oneCardQuiz = await call('/quiz', { body: { types: ['multiple_choice', 'true_false'] } })
  assert.equal(oneCardQuiz.data.questions[0].type, 'written')
  const oneCardLearn = await call('/learn/session/reset', {
    body: { restart: true, mode: 'master', config: { types: ['multiple_choice', 'true_false'] } }
  })
  assert.equal(oneCardLearn.status, 200, JSON.stringify(oneCardLearn.data))
  assert.deepEqual(oneCardLearn.data.config.types, ['written'])
})
