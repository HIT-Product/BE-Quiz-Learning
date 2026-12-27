import { Schema, model } from 'mongoose'
import { defaultChannels } from '../services/client/notificationRules.js'

const id = Schema.Types.ObjectId
export const Preferences = model(
  'NotificationPreferences',
  new Schema(
    {
      userId: { type: id, unique: true },
      channels: { type: Schema.Types.Mixed, default: defaultChannels },
      time: { type: String, default: '20:00', index: true }
    },
    { timestamps: true }
  )
)

export const Device = model(
  'NotificationDevice',
  new Schema(
    {
      userId: { type: id, index: true },
      sessionId: id,
      deviceId: String,
      endpoint: { type: String, unique: true },
      keys: { p256dh: String, auth: String }
    },
    { timestamps: true }
  )
)

export const Invitation = model(
  'RoomInvitation',
  new Schema(
    {
      roomId: id,
      sender: id,
      recipient: id,
      state: { type: String, default: 'pending' }
    },
    { timestamps: true }
  ).index({ roomId: 1, recipient: 1 }, { unique: true, partialFilterExpression: { state: 'pending' } })
)

export const Broadcast = model(
  'NotificationBroadcast',
  new Schema(
    {
      author: id,
      requestId: String,
      title: String,
      body: String,
      audience: String,
      total: Number,
      processed: { type: Number, default: 0 },
      state: { type: String, default: 'preparing' }
    },
    { timestamps: true }
  ).index({ author: 1, requestId: 1 }, { unique: true })
)
export const Batch = model(
  'NotificationBatch',
  new Schema({
    broadcast: { type: id, index: true },
    recipients: [id]
  })
)
