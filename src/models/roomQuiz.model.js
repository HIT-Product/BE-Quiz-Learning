import mongoose from 'mongoose'

const { ObjectId, Mixed } = mongoose.Schema.Types
const schema = new mongoose.Schema({
  roomId: { type: ObjectId, required: true, unique: true },
  roundId: { type: ObjectId, required: true },
  deckId: { type: ObjectId, required: true },
  questions: { type: [Mixed], required: true },
  submissions: {
    type: [{
      _id: false,
      userId: { type: ObjectId, required: true },
      missed: { type: [ObjectId], default: [] }
    }],
    default: []
  },
  endedAt: { type: Date, default: null },
  expiresAt: { type: Date, required: true, expires: 0 }
})

export default mongoose.model('RoomQuiz', schema)
