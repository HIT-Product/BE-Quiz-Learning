import mongoose from 'mongoose'

const schema = new mongoose.Schema({
  secret: { type: String, required: true, unique: true },
  expiresAt: { type: Date, required: true, expires: 0 },
  claimedBy: { type: mongoose.Schema.Types.ObjectId, default: null }
})

export default mongoose.model('GuestStudy', schema)
