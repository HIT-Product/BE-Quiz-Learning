import { Schema, model } from 'mongoose'

const schema = new Schema({
  ownerId: { type: Schema.Types.ObjectId, required: true },
  requestId: { type: String, required: true },
  input: { type: Schema.Types.Mixed, required: true },
  outline: { type: Schema.Types.Mixed, required: true },
  steps: { type: [Schema.Types.Mixed], required: true },
  revision: { type: Number, default: 0 },
  version: { type: Number, default: 0 },
  saveInput: Schema.Types.Mixed,
  pathId: Schema.Types.ObjectId,
  expiresAt: { type: Date, required: true, expires: 0 }
}, { timestamps: true })

schema.index({ ownerId: 1, requestId: 1 }, { unique: true })
schema.index({ ownerId: 1, updatedAt: -1 })

export default model('LearningPathDraft', schema)
