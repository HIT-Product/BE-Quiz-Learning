import mongoose from 'mongoose'

const schema = new mongoose.Schema({
  deckId: { type: mongoose.Schema.Types.ObjectId, required: true },
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true },
  kind: { type: String, required: true },
  payload: { type: mongoose.Schema.Types.Mixed, required: true },
  commit: { type: mongoose.Schema.Types.Mixed },
  submissionHash: String,
  receipt: { type: mongoose.Schema.Types.Mixed },
  expiresAt: { type: Date, required: true, expires: 0 }
})

export default mongoose.model('FlashcardDraft', schema)
