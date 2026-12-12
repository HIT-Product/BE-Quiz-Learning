import mongoose from 'mongoose'
import { StatusCodes } from 'http-status-codes'
import { deckModel, flashcardModel } from '../../models/index.js'
import roomQuizModel from '../../models/roomQuiz.model.js'
import { ApiError } from '../../utils/index.js'
import { matchAnswer, shuffle } from '../../utils/quiz.js'
import { buildMultipleChoice, buildWritten } from './question.service.js'
import studyRoomService from './studyRoom.service.js'

const missing = () => new ApiError(StatusCodes.NOT_FOUND, 'Không tìm thấy lượt học chung.')
const conflict = () => new ApiError(StatusCodes.CONFLICT, 'Lượt học đã thay đổi. Vui lòng thử lại.')

async function assertRoom(roomId, userId, moderatorOnly = false, credentials) {
  const { room } = await studyRoomService.assertJoinedParticipant(roomId, userId, credentials)
  if (moderatorOnly && ![room.hostId, room.deputyId].some(id => id && String(id) === String(userId))) {
    throw new ApiError(StatusCodes.FORBIDDEN, 'Chỉ chủ phòng hoặc phó phòng được điều khiển lượt học.')
  }
  return room
}

async function getPublicDeck(deckId) {
  const deck = await deckModel.findOne({ _id: deckId, visibility: 'public' }).select('title')
  if (!deck) throw new ApiError(StatusCodes.NOT_FOUND, 'Bộ thẻ không còn công khai.')
  return deck
}

function mostMissed(round) {
  const counts = new Map()
  for (const submission of round.submissions) {
    for (const id of submission.missed) counts.set(String(id), (counts.get(String(id)) ?? 0) + 1)
  }
  return round.questions
    .map((question) => ({
      flashcardId: question.flashcardId, questionText: question.questionText,
      count: counts.get(String(question.flashcardId)) ?? 0
    }))
    .filter(({ count }) => count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 3)
}

function present(round, deck, userId) {
  if (!round) return null
  const submitted = round.submissions.some((entry) => String(entry.userId) === String(userId))
  return {
    id: round.roundId,
    title: deck.title,
    ended: Boolean(round.endedAt),
    submitted,
    completed: round.submissions.length,
    questions: round.endedAt || submitted ? [] : round.questions.map(({ flashcardId, type, questionText, options }) => ({
      flashcardId, type, questionText, options
    })),
    missed: round.endedAt ? mostMissed(round) : []
  }
}

const current = (roomId) => roomQuizModel.findOne({ roomId, expiresAt: { $gt: new Date() } })

async function get(roomId, userId, _body, credentials) {
  await assertRoom(roomId, userId, false, credentials)
  const round = await current(roomId)
  return round ? present(round, await getPublicDeck(round.deckId), userId) : null
}

async function start(roomId, userId, { deckId, retryRoundId }, credentials) {
  await assertRoom(roomId, userId, true, credentials)
  const previous = await current(roomId)
  if (previous && !previous.endedAt) throw conflict()
  if (retryRoundId && (!previous || String(previous.roundId) !== retryRoundId)) throw conflict()
  const deck = await getPublicDeck(retryRoundId ? previous.deckId : deckId)
  const cards = await flashcardModel.find({ deckId: deck._id }).lean()
  const missedIds = new Set(retryRoundId ? mostMissed(previous).map(({ flashcardId }) => String(flashcardId)) : [])
  const selected = retryRoundId
    ? cards.filter(({ _id }) => missedIds.has(String(_id)))
    : shuffle(cards).slice(0, 10)
  if (!selected.length) throw new ApiError(StatusCodes.BAD_REQUEST, 'Không có thẻ phù hợp cho lượt học chung.')
  const build = cards.length > 1 ? buildMultipleChoice : buildWritten
  const round = {
    roundId: new mongoose.Types.ObjectId(), roomId, deckId: deck._id,
    questions: selected.map((card) => build(card, cards)),
    submissions: [], endedAt: null, expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
  }
  try {
    const saved = await roomQuizModel.findOneAndUpdate(
      previous ? { roomId, roundId: previous.roundId, endedAt: { $ne: null } } : { roomId, expiresAt: { $lte: new Date() } },
      { $set: round },
      { upsert: !previous, new: true }
    )
    if (!saved) throw conflict()
    return present(saved, deck, userId)
  } catch (error) {
    if (error.code === 11000) throw conflict()
    throw error
  }
}

async function submit(roomId, userId, { roundId, answers }, credentials) {
  await assertRoom(roomId, userId, false, credentials)
  const round = await current(roomId)
  if (!round || String(round.roundId) !== roundId) throw missing()
  const deck = await getPublicDeck(round.deckId)
  if (round.submissions.some((entry) => String(entry.userId) === String(userId))) {
    return present(round, deck, userId)
  }
  const byCard = new Map(answers.map(({ flashcardId, answer }) => [flashcardId, answer]))
  const missed = round.questions
    .filter(({ flashcardId, correctAnswer }) => !matchAnswer(byCard.get(String(flashcardId)) ?? '', correctAnswer))
    .map(({ flashcardId }) => flashcardId)
  const saved = await roomQuizModel.findOneAndUpdate(
    { _id: round._id, roundId: round.roundId, endedAt: null, 'submissions.userId': { $ne: userId } },
    { $push: { submissions: { userId, missed } } },
    { new: true }
  )
  if (saved) return present(saved, deck, userId)
  const latest = await current(roomId)
  if (String(latest?.roundId) === roundId && latest.submissions.some((entry) => String(entry.userId) === String(userId))) {
    return present(latest, deck, userId)
  }
  throw conflict()
}

async function end(roomId, userId, { roundId }, credentials) {
  await assertRoom(roomId, userId, true, credentials)
  const round = await current(roomId)
  if (!round || String(round.roundId) !== roundId) throw missing()
  const deck = await getPublicDeck(round.deckId)
  const saved = round.endedAt ? round : await roomQuizModel.findOneAndUpdate(
    { _id: round._id, roundId: round.roundId, endedAt: null }, { $set: { endedAt: new Date() } }, { new: true }
  )
  if (!saved) throw conflict()
  return present(saved, deck, userId)
}

export default { get, start, submit, end }
