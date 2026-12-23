import { Schema, model } from 'mongoose'

const schema = new Schema({
  userId: { type: Schema.Types.ObjectId, required: true },
  pathId: { type: Schema.Types.ObjectId, required: true }
}, { timestamps: true })

schema.index({ userId: 1, pathId: 1 }, { unique: true })
schema.index({ userId: 1, createdAt: -1 })

export default model('LearningPathBookmark', schema)
