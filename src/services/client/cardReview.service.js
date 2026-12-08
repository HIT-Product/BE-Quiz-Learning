import { LEARNING_STATUS } from '../../constants/index.js'
import { cardProgressModel } from '../../models/index.js'
import { guestStudy } from '../../utils/guestStudy.js'

export async function recordCardReview(
  userId,
  flashcardId,
  remembered,
  reviewedAt = new Date(),
  status = remembered ? LEARNING_STATUS.REMEMBERED : LEARNING_STATUS.LEARNING,
  quizAttemptId,
  expectedReview
) {
  const guest = guestStudy.getStore()
  const nextStreak = remembered ? { $add: [{ $ifNull: ['$correctStreak', 0] }, 1] } : 0
  const nextInterval = remembered
    ? { $arrayElemAt: [[1, 3, 7, 14], { $min: [{ $ifNull: ['$correctStreak', 0] }, 3] }] }
    : 1
  const newer = { $lt: [{ $ifNull: ['$lastReviewedAt', new Date(0)] }, reviewedAt] }
  const applied = { $ifNull: ['$appliedQuizAttempts', []] }
  const unapplied = quizAttemptId ? { $not: [{ $in: [quizAttemptId, applied] }] } : newer
  const updateSchedule = quizAttemptId ? { $and: [unapplied, newer] } : newer
  const filter = { userId, flashcardId }
  const dueDate = {
    $dateAdd: {
      startDate: { $dateTrunc: { date: reviewedAt, unit: 'day', timezone: 'Asia/Ho_Chi_Minh' } },
      unit: 'day',
      amount: nextInterval
    }
  }
  const pipeline = [
    {
      $set: {
        status: { $cond: [updateSchedule, status, '$status'] },
        reviewCount: { $cond: [unapplied, { $add: [{ $ifNull: ['$reviewCount', 0] }, 1] }, '$reviewCount'] },
        nextReviewAt: { $cond: [updateSchedule, dueDate, '$nextReviewAt'] },
        correctStreak: { $cond: [updateSchedule, nextStreak, '$correctStreak'] },
        lastReviewedAt: { $cond: [updateSchedule, reviewedAt, '$lastReviewedAt'] },
        ...(expectedReview !== undefined && {
          pendingReviewActivity: { $concatArrays: [
            { $ifNull: ['$pendingReviewActivity', []] },
            [{ expectedReview, reviewedAt }]
          ] }
        }),
        ...(quizAttemptId && { appliedQuizAttempts: { $setUnion: [applied, [quizAttemptId]] } }),
        ...(guest && { guestExpiresAt: guest.expiresAt })
      }
    }
  ]
  const options = { returnDocument: 'after', updatePipeline: true, setDefaultsOnInsert: false }
  if (expectedReview !== undefined) {
    return cardProgressModel.findOneAndUpdate({
      ...filter, lastReviewedAt: expectedReview,
      $expr: newer,
      status: { $in: [LEARNING_STATUS.LEARNING, LEARNING_STATUS.REMEMBERED] }
    }, pipeline, options)
  }
  try {
    return await cardProgressModel.findOneAndUpdate(filter, pipeline, { ...options, upsert: true })
  } catch (error) {
    if (error.code !== 11000) throw error
    return cardProgressModel.findOneAndUpdate(filter, pipeline, options)
  }
}
