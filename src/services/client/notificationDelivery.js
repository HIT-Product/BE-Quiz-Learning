import { notificationModel } from '../../models/index.js'
import { Preferences, Device } from '../../models/notificationDelivery.model.js'
import { redisClient } from '../../configs/redis.config.js'
import { defaultChannels, categories } from './notificationRules.js'

export const updatesChannel = 'quiz:notifications:refresh'
export function refresh(userId) {
  redisClient.publish(updatesChannel, String(userId)).catch(() => {})
}

export async function deliver(event) {
  const { userId, dedupKey, type } = event
  const settings = await Preferences.findOne({ userId }).lean()
  const { inbox, push } = (settings?.channels || defaultChannels())[categories[type]]
  const pendingDevices = push ? await Device.distinct('_id', { userId }) : []
  if (!inbox && !pendingDevices.length) return null
  const result = await notificationModel.updateOne(
    { userId, dedupKey },
    {
      $setOnInsert: {
        ...event,
        inbox,
        pendingDevices,
        ...(pendingDevices.length && { retryAt: new Date() })
      }
    },
    { upsert: true }
  )
  if (result.upsertedCount && inbox) refresh(userId)
  return result.upsertedId
}
