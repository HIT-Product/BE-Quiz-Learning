import mongoose, { model } from 'mongoose'

import { POMODORO_PHASE, POMODORO_STATUS, ROOM_LIMITS, ROOM_STATUS, ROOM_VISIBILITY } from '../constants/index.js'

const pomodoroStateSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: Object.values(POMODORO_STATUS),
      default: POMODORO_STATUS.IDLE
    },
    phase: {
      type: String,
      enum: [...Object.values(POMODORO_PHASE), null],
      default: null
    },
    endsAt: { type: Date, default: null },
    remainingSec: { type: Number, min: 0, default: null },
    version: { type: Number, min: 0, default: 0 }
  },
  { _id: false }
)

const studyRoomSchema = new mongoose.Schema(
  {
    hostId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    ownerSlot: { type: mongoose.Schema.Types.ObjectId, unique: true, sparse: true, select: false },
    creatorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', immutable: true },
    deputyId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    hostOfflineUntil: { type: Date, default: null },
    closeReason: { type: String, enum: ['manual', 'empty'] },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: ROOM_LIMITS.TITLE_MAX
    },
    visibility: {
      type: String,
      enum: Object.values(ROOM_VISIBILITY),
      default: ROOM_VISIBILITY.PRIVATE
    },
    roomCode: {
      type: String,
      required: true,
      unique: true
    },
    pomodoroWorkMin: {
      type: Number,
      default: 25,
      min: ROOM_LIMITS.WORK_MIN,
      max: ROOM_LIMITS.WORK_MAX
    },
    pomodoroBreakMin: {
      type: Number,
      default: 5,
      min: ROOM_LIMITS.BREAK_MIN,
      max: ROOM_LIMITS.BREAK_MAX
    },
    maxParticipants: {
      type: Number,
      default: ROOM_LIMITS.MAX_PARTICIPANTS_DEFAULT,
      min: ROOM_LIMITS.MIN_PARTICIPANTS,
      max: ROOM_LIMITS.MAX_PARTICIPANTS_HARD
    },
    status: {
      type: String,
      enum: Object.values(ROOM_STATUS),
      default: ROOM_STATUS.OPEN,
      index: true
    },
    closedAt: { type: Date, default: null },
    emptySince: { type: Date, default: null },
    pomodoro: {
      type: pomodoroStateSchema,
      default: () => ({})
    },
    settings: {
      requireApproval: { type: Boolean, default: true },
      membersCanInvite: { type: Boolean, default: true },
      chatEnabled: { type: Boolean, default: true },
      leaderboardEnabled: { type: Boolean, default: true },
      cameraAllowed: { type: Boolean, default: true },
      micAllowed: { type: Boolean, default: true },
      screenShareAllowed: { type: Boolean, default: true },
      micLocked: { type: Boolean, default: false }
    }
  },
  { timestamps: true }
)

studyRoomSchema.index({ visibility: 1, status: 1, createdAt: -1 })
studyRoomSchema.index({ status: 1, emptySince: 1 })
studyRoomSchema.index({ hostId: 1, status: 1 })
studyRoomSchema.index({ createdAt: -1 })

export default model('StudyRoom', studyRoomSchema)
