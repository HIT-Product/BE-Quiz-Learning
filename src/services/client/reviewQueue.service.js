import { Types } from 'mongoose'
import { DECK_VISIBILITY, LEARNING_STATUS } from '../../constants/index.js'
import { cardProgressModel, deckModel, flashcardModel } from '../../models/index.js'
import { shiftDateKey, STUDY_TIMEZONE, toDateKey } from './studyActivity.service.js'

const midnight = (day) => new Date(day + 'T00:00:00+07:00')

function accessibleProgress(userId) {
  const actor = new Types.ObjectId(userId)
  return [
    { $match: { userId: actor, status: { $in: [LEARNING_STATUS.LEARNING, LEARNING_STATUS.REMEMBERED] } } },
    { $set: { dueAt: { $ifNull: ['$nextReviewAt', '$lastReviewedAt', new Date(0)] } } },
    { $lookup: { from: flashcardModel.collection.name, localField: 'flashcardId', foreignField: '_id', as: 'card' } },
    { $unwind: '$card' },
    { $lookup: { from: deckModel.collection.name, localField: 'card.deckId', foreignField: '_id', as: 'deck' } },
    { $unwind: '$deck' },
    { $match: { $or: [{ 'deck.ownerId': actor }, { 'deck.visibility': DECK_VISIBILITY.PUBLIC }] } }
  ]
}

export async function getReviewOverview(userId, now = new Date()) {
  const today = toDateKey(now)
  const forecast = Array.from({ length: 7 }, (_, index) => ({ date: shiftDateKey(today, index), count: 0 }))
  const [summary] = await cardProgressModel.aggregate([
    ...accessibleProgress(userId),
    { $facet: {
      scheduled: [
        { $match: { dueAt: { $lt: midnight(shiftDateKey(today, 7)) } } },
        { $group: { _id: { $cond: [
          { $lt: ['$dueAt', midnight(today)] }, today,
          { $dateToString: { date: '$dueAt', format: '%Y-%m-%d', timezone: STUDY_TIMEZONE } }
        ] }, count: { $sum: 1 } } }
      ],
      mastered: [{ $match: { status: LEARNING_STATUS.REMEMBERED, correctStreak: { $gte: 3 } } }, { $count: 'count' }]
    } }
  ])
  const counts = new Map(summary.scheduled.map(({ _id, count }) => [_id, count]))
  for (const day of forecast) day.count = counts.get(day.date) ?? 0
  return { dueToday: forecast[0].count, mastered: summary.mastered[0]?.count ?? 0, forecast }
}

export function getDueCards(userId, now = new Date()) {
  return cardProgressModel.aggregate([
    ...accessibleProgress(userId),
    { $match: { dueAt: { $lt: midnight(shiftDateKey(toDateKey(now), 1)) } } },
    { $sort: { dueAt: 1, _id: 1 } },
    { $limit: 100 },
    { $project: {
      _id: '$card._id', deckId: '$deck._id', deckTitle: '$deck.title',
      front: '$card.front', back: '$card.back', ipa: '$card.ipa', example: '$card.example',
      lastReviewedAt: { $ifNull: ['$lastReviewedAt', null] }
    } }
  ])
}
