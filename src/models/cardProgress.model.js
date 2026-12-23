import mongoose, { model } from 'mongoose'
import { guestStudyExpiry } from '../utils/guestStudy.js'

import { LEARNING_STATUS, LEARNING_STATUSES } from '../constants/index.js'

const cardProgressSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    flashcardId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Flashcard',
      required: true
    },
    status: {
      type: String,
      enum: LEARNING_STATUSES,
      default: LEARNING_STATUS.NEW
    },
    reviewCount: {
      type: Number,
      default: 0
    },
    appliedQuizAttempts: {
      type: [mongoose.Schema.Types.ObjectId],
      default: undefined,
      select: false
    },
    lastReviewedAt: {
      type: Date,
      default: null
    },
    starred: { type: Boolean, default: false },
    correctStreak: { type: Number, default: 0 },
    nextReviewAt: { type: Date, default: null },
    pendingReviewActivity: {
      type: [new mongoose.Schema({ expectedReview: Date, reviewedAt: Date }, { _id: false })],
      default: undefined,
      select: false
    }
  },
  {
    timestamps: false
  }
)

cardProgressSchema.index({ userId: 1, flashcardId: 1 }, { unique: true })

cardProgressSchema.plugin(guestStudyExpiry)

export default model('CardProgress', cardProgressSchema)
