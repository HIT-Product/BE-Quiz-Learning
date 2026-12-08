import { Schema, model } from 'mongoose'

const learningPathSchema = new Schema({
  ownerId: { type: Schema.Types.ObjectId, required: true },
  requestId: String,
  source: { type: String, enum: ['manual', 'ai'], required: true },
  visibility: { type: String, enum: ['private', 'public'], default: 'private' },
  title: { type: String, required: true },
  description: { type: String, default: '' },
  deckIds: [{ type: Schema.Types.ObjectId, ref: 'Deck' }],
  pending: { type: [Schema.Types.Mixed], default: undefined, select: false }
}, { timestamps: true })

learningPathSchema.index({ ownerId: 1, createdAt: -1 })
learningPathSchema.index({ visibility: 1, createdAt: -1, _id: -1 })
learningPathSchema.index({ title: 'text', description: 'text' })
learningPathSchema.index({ ownerId: 1, requestId: 1 }, { unique: true, partialFilterExpression: { requestId: { $type: 'string' } } })

export default model('LearningPath', learningPathSchema)
