import mongoose, { model } from 'mongoose'

export const REQUEST_STATUS = {
  PENDING: 'pending',
  APPROVED: 'approved',
  JOINED: 'joined',
  REJECTED: 'rejected',
  CANCELLED: 'cancelled',
  EXPIRED: 'expired'
}

const schema = new mongoose.Schema({
  roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'StudyRoom', required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  status: { type: String, enum: Object.values(REQUEST_STATUS), required: true },
  active: { type: Boolean, default: true },
  expiresAt: { type: Date, required: true },
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  purgeAt: Date
}, { timestamps: true })

schema.index({ userId: 1 }, { unique: true, partialFilterExpression: { active: true } })
schema.index({ roomId: 1, status: 1, createdAt: 1, _id: 1 })
schema.index({ active: 1, expiresAt: 1 })
schema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 })

export default model('RoomJoinRequest', schema)
