import { LEARN_SESSION_STATUS } from '../../constants/index.js'
import {
  cardProgressModel, deckModel, flashcardModel, learnSessionModel, quizAttemptModel
} from '../../models/index.js'
import guestStudyModel from '../../models/guestStudy.model.js'

export async function claimGuestStudy(filter, userId) {
  if (!filter) return
  const guest = await guestStudyModel.findOneAndUpdate(
    { ...filter, $or: [{ claimedBy: null }, { claimedBy: userId }] },
    { $set: { claimedBy: userId } },
    { new: true }
  )
  if (!guest) return

  const source = { userId: guest._id }
  const transfer = { $set: { userId }, $unset: { guestExpiresAt: '' } }
  const progress = await cardProgressModel.find(source).lean()
  const cards = await flashcardModel.find({ _id: { $in: progress.map((item) => item.flashcardId) } })
    .select('deckId').lean()
  const sessions = await learnSessionModel.find(source).select('deckId status').lean()
  const attempts = await quizAttemptModel.find(source).distinct('deckId')
  const decks = await deckModel.find({
    _id: { $in: [...cards.map((card) => card.deckId), ...sessions.map((session) => session.deckId), ...attempts] },
    $or: [{ visibility: 'public' }, { ownerId: userId }]
  }).select('_id').lean()
  const accessible = new Set(decks.map(({ _id }) => String(_id)))
  const cardIds = new Set(cards.filter((card) => accessible.has(String(card.deckId))).map((card) => String(card._id)))

  for (const item of progress) {
    if (!cardIds.has(String(item.flashcardId))) continue
    const key = { userId, flashcardId: item.flashcardId }
    try {
      await cardProgressModel.updateOne(key, { $setOnInsert: key }, { upsert: true })
    } catch (error) {
      if (error.code !== 11000) throw error
    }
    await cardProgressModel.updateOne(
      { ...key, $or: [{ lastReviewedAt: null }, { lastReviewedAt: { $lt: item.lastReviewedAt } }] },
      {
        $set: {
          status: item.status, lastReviewedAt: item.lastReviewedAt,
          correctStreak: item.correctStreak ?? 0, nextReviewAt: item.nextReviewAt ?? null
        },
        $max: { reviewCount: item.reviewCount }
      }
    )
  }
  await quizAttemptModel.updateMany({ ...source, deckId: { $in: decks.map(({ _id }) => _id) } }, transfer)
  for (const session of sessions) {
    if (!accessible.has(String(session.deckId))) continue
    try {
      await learnSessionModel.updateOne({ ...source, _id: session._id }, transfer)
    } catch (error) {
      if (error.code !== 11000 || session.status !== LEARN_SESSION_STATUS.IN_PROGRESS) throw error
      // The account already has an open session for this deck.
    }
  }
  return guest._id
}
