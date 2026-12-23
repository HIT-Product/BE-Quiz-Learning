import mongoose from 'mongoose'

import {
  deckModel,
  flashcardModel,
  learnSessionModel,
  folderModel,
  cardProgressModel,
  quizAttemptModel,
  studyActivityModel
} from '../../models/index.js'
import { calculateStudyStreak, shiftDateKey, toDateKey } from './studyActivity.service.js'
import { getReviewOverview } from './reviewQueue.service.js'

const getStudyQueue = async (userId) => {
  const cutoff = new Date(shiftDateKey(toDateKey(), 1) + 'T00:00:00+07:00')
  const [sessions, queue] = await Promise.all([
    learnSessionModel.aggregate([
      { $match: { userId, status: 'in_progress', step: { $gt: 0 } } },
      { $sort: { updatedAt: -1 } },
      { $lookup: { from: deckModel.collection.name, localField: 'deckId', foreignField: '_id', as: 'deck' } },
      { $unwind: '$deck' },
      { $match: { $or: [{ 'deck.ownerId': userId }, { 'deck.visibility': 'public' }] } },
      { $limit: 1 },
      { $project: { deckId: 1, title: '$deck.title', updatedAt: 1 } }
    ]),
    cardProgressModel.aggregate([
      { $match: { userId, $or: [{ status: 'learning' }, { nextReviewAt: { $lt: cutoff } }] } },
      { $lookup: { from: flashcardModel.collection.name, localField: 'flashcardId', foreignField: '_id', as: 'card' } },
      { $unwind: '$card' },
      { $lookup: { from: deckModel.collection.name, localField: 'card.deckId', foreignField: '_id', as: 'deck' } },
      { $unwind: '$deck' },
      { $match: { $or: [{ 'deck.ownerId': userId }, { 'deck.visibility': 'public' }] } },
      { $group: {
        _id: '$deck._id',
        title: { $first: '$deck.title' },
        latest: { $max: '$lastReviewedAt' },
        learning: { $sum: { $cond: [{ $eq: ['$status', 'learning'] }, 1, 0] } },
        due: { $sum: { $cond: [
          { $and: [{ $ne: [{ $ifNull: ['$nextReviewAt', null] }, null] }, { $lt: ['$nextReviewAt', cutoff] }] }, 1, 0
        ] } }
      } },
      { $sort: { due: -1, latest: -1, _id: 1 } },
      { $limit: 1 }
    ])
  ])
  return { session: sessions[0] ?? null, deck: queue[0] ?? null }
}

// Tổng hợp dữ liệu Dashboard của một người dùng.
const getOverview = async (userId) => {
  // Mongoose không tự ép kiểu ObjectId bên trong aggregation pipeline.
  const ownerId = new mongoose.Types.ObjectId(userId)

  // Các truy vấn không phụ thuộc nhau nên được chạy song song.
  const [totalDecks, totalFolders, progressAgg, quizAgg, activityDays, recentDecks, recentAttempts, studyQueue, spacedReview] = await Promise.all(
    [
      deckModel.countDocuments({ ownerId }),
      folderModel.countDocuments({ ownerId }),

      // Tổng thẻ và tiến độ dùng cùng tập thẻ trong thư viện hiện tại.
      deckModel.aggregate([
        { $match: { ownerId } },
        { $lookup: { from: flashcardModel.collection.name, localField: '_id', foreignField: 'deckId', as: 'cards' } },
        { $unwind: '$cards' },
        {
          $lookup: {
            from: cardProgressModel.collection.name,
            localField: 'cards._id',
            foreignField: 'flashcardId',
            pipeline: [{ $match: { userId: ownerId } }, { $project: { _id: 0, status: 1 } }],
            as: 'progress'
          }
        },
        { $group: { _id: { $ifNull: [{ $first: '$progress.status' }, 'new'] }, count: { $sum: 1 } } }
      ]),

      // Điểm trung bình và số lượt quiz đã nộp.
      quizAttemptModel.aggregate([
        { $match: { userId: ownerId, submittedAt: { $ne: null } } },
        { $group: { _id: null, avgScore: { $avg: '$score' }, attempts: { $sum: 1 } } }
      ]),

      // Mỗi document đại diện cho một ngày học trong timezone đã chốt.
      studyActivityModel.find({ userId: ownerId }).sort({ dateKey: 1 }).select('dateKey -_id').lean(),

      // Năm deck được cập nhật gần nhất.
      deckModel.find({ ownerId }).sort({ updatedAt: -1 }).limit(5),

      // Năm lượt quiz gần nhất, kèm tên deck.
      quizAttemptModel
        .find({ userId: ownerId, submittedAt: { $ne: null } })
        .sort({ submittedAt: -1 })
        .limit(5)
        .populate('deckId', 'title'),
      getStudyQueue(ownerId),
      getReviewOverview(ownerId)
    ]
  )

  // Aggregation trả mảng rỗng khi chưa có dữ liệu.
  const totalCards = progressAgg.reduce((total, row) => total + row.count, 0)

  const progressByStatus = { new: 0, learning: 0, remembered: 0 }
  for (const row of progressAgg) {
    progressByStatus[row._id] = row.count
  }
  const studiedCards = progressByStatus.learning + progressByStatus.remembered

  const avgQuizScore = quizAgg[0] ? Math.round(quizAgg[0].avgScore) : 0
  const totalQuizAttempts = quizAgg[0]?.attempts || 0

  // Tiến độ tổng thể là tỷ lệ thẻ đã nhớ trên tổng số thẻ.
  const overallProgress = totalCards > 0 ? Math.round((progressByStatus.remembered / totalCards) * 100) : 0
  const studyStreak = calculateStudyStreak(
    activityDays.map((activity) => activity.dateKey),
    toDateKey()
  )

  return {
    stats: {
      totalDecks,
      totalFolders,
      totalCards,
      studiedCards,
      avgQuizScore,
      totalQuizAttempts,
      overallProgress
    },
    studyStreak,
    studyQueue,
    spacedReview,
    progressByStatus,
    recentDecks,
    recentAttempts
  }
}

export default { getOverview }
