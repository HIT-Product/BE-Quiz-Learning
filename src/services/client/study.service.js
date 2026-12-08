import { StatusCodes } from 'http-status-codes'
import { recordCardReview } from './cardReview.service.js'
import { guestStudy } from '../../utils/guestStudy.js'

import { DECK_VISIBILITY, LEARNING_STATUS } from '../../constants/index.js'
import { deckModel, flashcardModel, cardProgressModel, learnSessionModel } from '../../models/index.js'
import { ApiError } from '../../utils/index.js'
import { STUDY_ACTIVITY_SOURCE, recordStudyActivity, shiftDateKey, toDateKey } from './studyActivity.service.js'

// Kiểm tra quyền truy cập deck.
const getAccessibleDeck = async (deckId, userId) => {
  const deck = await deckModel.findById(deckId)
  if (!deck) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Không tìm thấy bộ thẻ.')
  }
  const isOwner = String(deck.ownerId) === String(userId)
  if (!isOwner && deck.visibility !== DECK_VISIBILITY.PUBLIC) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Không tìm thấy bộ thẻ.')
  }
  return deck
}

const getStudyDeck = async (deckId, userId, peek = false) => {
  const deck = await getAccessibleDeck(deckId, userId)
  const learn = peek ? null : await learnSessionModel.findOne({ deckId, userId, status: 'in_progress' })
    .select('updatedAt').lean()
  return {
    title: deck.title,
    isOwner: String(deck.ownerId) === String(userId),
    cardCount: deck.cardCount,
    learnerId: peek ? null : userId,
    learnUpdatedAt: learn?.updatedAt ?? null,
    guest: Boolean(guestStudy.getStore())
  }
}

// Bắt đầu phiên lật thẻ.
const startSession = async (deckId, userId, filter = 'all') => {
  const deck = await getAccessibleDeck(deckId, userId)

  const cards = await flashcardModel.find({ deckId }).sort({ sortOrder: 1, createdAt: 1 })

  const progresses = userId ? await cardProgressModel.find({
    userId,
    flashcardId: { $in: cards.map((c) => c._id) }
  }) : []
  const statusMap = new Map(progresses.map((p) => [p.flashcardId.toString(), p]))

  const withStatus = cards.map((card) => ({
    _id: card._id,
    front: card.front,
    back: card.back,
    ...(card.ipa && { ipa: card.ipa }),
    ...(card.example && { example: card.example }),
    ...(card.sourceExcerpt?.page && { sourcePage: card.sourceExcerpt.page }),
    status: statusMap.get(card._id.toString())?.status || LEARNING_STATUS.NEW,
    starred: statusMap.get(card._id.toString())?.starred === true
  }))

  const summary = { total: cards.length, new: 0, learning: 0, remembered: 0 }
  for (const c of withStatus) summary[c.status]++

  let items = withStatus
  if (filter === 'starred') {
    items = withStatus.filter((card) => card.starred)
  } else if (filter === 'due') {
    const endOfToday = new Date(shiftDateKey(toDateKey(), 1) + 'T00:00:00+07:00')
    items = withStatus.filter((card) => {
      const progress = statusMap.get(card._id.toString())
      return card.status !== LEARNING_STATUS.NEW &&
        (progress.nextReviewAt ?? progress.lastReviewedAt ?? new Date(0)) < endOfToday
    })
  } else if (filter === 'in-progress') {
    items = withStatus.filter((card) => card.status === LEARNING_STATUS.LEARNING)
  } else if (filter === LEARNING_STATUS.NEW || filter === LEARNING_STATUS.REMEMBERED) {
    items = withStatus.filter((i) => i.status === filter)
  } else if (filter === LEARNING_STATUS.LEARNING) {
    items = withStatus.filter((i) => i.status === LEARNING_STATUS.NEW || i.status === LEARNING_STATUS.LEARNING)
  }

  return { deckId, title: deck.title, filter, summary, sessionSize: items.length, cards: items }
}

// Ghi nhận kết quả review thẻ.
const reviewCard = async (deckId, cardId, userId, remembered, expectedReview) => {
  await getAccessibleDeck(deckId, userId)

  const card = await flashcardModel.findOne({ _id: cardId, deckId })
  if (!card) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Không tìm thấy thẻ học.')
  }

  const reviewedAt = new Date()
  const progress = await recordCardReview(userId, cardId, remembered, reviewedAt, undefined, undefined, expectedReview)

  if (expectedReview === undefined) {
    if (progress) await recordStudyActivity(userId, STUDY_ACTIVITY_SOURCE.CARD_REVIEW, reviewedAt)
    return progress
  }

  const filter = { userId, flashcardId: cardId }
  const receipt = progress
    ? { reviewedAt }
    : (await cardProgressModel.findOne(filter).select('+pendingReviewActivity').lean())
        ?.pendingReviewActivity?.find((item) => item.expectedReview?.getTime() === expectedReview?.getTime())
  if (receipt) {
    await recordStudyActivity(userId, STUDY_ACTIVITY_SOURCE.CARD_REVIEW, receipt.reviewedAt)
    await cardProgressModel.updateOne(filter, {
      $pull: { pendingReviewActivity: { expectedReview, reviewedAt: receipt.reviewedAt } }
    })
  }

  return progress
}

const setStar = async (deckId, cardId, userId, starred) => {
  await getAccessibleDeck(deckId, userId)
  if (!await flashcardModel.exists({ _id: cardId, deckId })) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Không tìm thấy thẻ học.')
  }
  await cardProgressModel.updateOne({ userId, flashcardId: cardId }, { $set: { starred } }, { upsert: true })
  return { starred }
}

export default { startSession, reviewCard, getStudyDeck, setStar }
