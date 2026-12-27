import { Queue, Worker } from 'bullmq'
import * as webpush from 'web-push'
import { redisClient, createRedisClient } from '../configs/redis.config.js'
import { logger } from '../utils/index.js'
import { notificationModel as Notice, sessionModel, userModel, studyActivityModel } from '../models/index.js'
import { Device, Preferences, Broadcast, Batch } from '../models/notificationDelivery.model.js'
import { categories, milestones, studyReminder, describe, validEndpoint } from '../services/client/notificationRules.js'
import { deliver } from '../services/client/notificationDelivery.js'
import { getReviewOverview } from '../services/client/reviewQueue.service.js'
import { toDateKey, shiftDateKey, calculateStudyStreak } from '../services/client/studyActivity.service.js'

const minute = (now) => new Date(now.getTime() + 7 * 3600000).toISOString().slice(11, 16)
const options = {
  removeOnComplete: true,
  removeOnFail: 100,
  attempts: 3,
  backoff: { type: 'exponential', delay: 3000 }
}

async function remind(user, today, time) {
  const userId = user._id
  const prefs = await Preferences.findOne({ userId }).lean()
  if ((prefs?.time || '20:00') !== time || today !== toDateKey()) return
  const { dueToday } = await getReviewOverview(userId)
  const studied = await studyActivityModel.exists({ userId, dateKey: today })
  const data = studyReminder(dueToday, studied)
  if (data) await deliver({ userId, type: 'review', dedupKey: 'review:' + today, data })
}

export async function schedule(now) {
  const today = toDateKey(now)
  const time = minute(now)
  const users = { role: 'user', bannedAt: null }
  const selected = time === '20:00' ? userModel.find(users).select('_id') : Preferences.find({ time }).select('userId')
  for await (const record of selected.lean().cursor({ batchSize: 100 })) {
    if (record.userId && !(await userModel.exists({ ...users, _id: record.userId }))) continue
    await remind({ _id: record.userId || record._id }, today, time)
  }
  if (time === '09:00') {
    for (const days of [1, 3]) {
      const from = new Date(shiftDateKey(today, days) + 'T00:00:00+07:00')
      const until = new Date(+from + 86400000)
      for await (const user of userModel
        .find({ ...users, premiumUntil: { $gte: from, $lt: until } })
        .select('premiumUntil')
        .lean()
        .cursor()) {
        await deliver({
          userId: user._id,
          type: 'premium',
          dedupKey: 'premium:' + +user.premiumUntil + ':' + days,
          data: {
            title: 'Premium sắp hết hạn',
            body: 'Gói Premium của bạn còn ' + days + ' ngày.',
            expires: +user.premiumUntil
          }
        })
      }
    }
  }
  // Overlap adjacent scans so slow writes and worker retries cannot lose the first activity.
  for await (const activity of studyActivityModel
    .find({ dateKey: today, updatedAt: { $gte: new Date(+now - 180000) } })
    .lean()
    .cursor()) {
    const userId = activity.userId
    const history = await studyActivityModel.distinct('dateKey', {
      userId,
      dateKey: { $gte: shiftDateKey(today, -365), $lte: today }
    })
    const { currentDays } = calculateStudyStreak(history, today)
    if (milestones.includes(currentDays))
      await deliver({
        userId,
        type: 'streak',
        dedupKey: 'streak:' + today,
        data: { title: 'Bạn đã học ' + currentDays + ' ngày liên tiếp!', body: 'Cùng duy trì chuỗi học nhé.' }
      })
  }
}

async function sendDevice(note, deviceId, channels, send) {
  const device = await Device.findOne({ _id: deviceId, userId: note.userId }).lean()
  if (!device || !channels?.push || !validEndpoint(device.endpoint)) return
  const { sessionId, userId, endpoint, keys } = device
  if (!(await sessionModel.exists({ _id: sessionId, userId, expiresAt: { $gt: new Date() } }))) {
    await Device.deleteOne({ _id: deviceId, sessionId })
    return
  }
  const dm = note.type === 'direct_message'
  if (dm && channels.inbox) {
    const key = 'notice:visible:' + userId + ':' + device.deviceId
    if (await redisClient.zcount(key, Date.now() - 35000, '+inf')) return
  }
  const { title, path } = describe(note)
  const payload = {
    id: note.id,
    path,
    userId,
    title: dm ? 'Bạn có tin nhắn mới' : title,
    body: dm || note.type === 'announcement' ? 'Mở Quiz Learning để xem.' : note.data?.body
  }
  try {
    await send({ endpoint, keys }, JSON.stringify(payload), {
      TTL: 3600,
      timeout: 8000,
      vapidDetails: {
        subject: process.env.VAPID_SUBJECT,
        publicKey: process.env.VAPID_PUBLIC_KEY,
        privateKey: process.env.VAPID_PRIVATE_KEY
      }
    })
  } catch (error) {
    if ([404, 410].includes(error.statusCode)) await Device.deleteOne({ _id: deviceId, sessionId })
    else throw error
  }
}

export async function dispatch(send = webpush.sendNotification) {
  for (let i = 0; i < 100; i++) {
    const note = await Notice.findOneAndUpdate(
      { retryAt: { $lte: new Date() } },
      { $set: { retryAt: new Date(Date.now() + 120000) }, $inc: { attempts: 1 } },
      { returnDocument: 'after', sort: { retryAt: 1 } }
    ).populate('actorId', 'displayName')
    if (!note) break
    const { userId } = note
    const prefs = await Preferences.findOne({ userId }).lean()
    const user = await userModel.findOne({ _id: userId, bannedAt: null }).select('premiumUntil').lean()
    const valid = user && (note.type !== 'premium' || +user.premiumUntil === note.data.expires)
    const remaining = []
    if (valid && note.attempts <= 4) {
      for (const device of note.pendingDevices) {
        try {
          await sendDevice(note, device, prefs?.channels[categories[note.type]], send)
          await Notice.updateOne({ _id: note.id }, { $pull: { pendingDevices: device } })
        } catch (err) {
          logger.warn('notice push failed: ' + err.name)
          if (note.attempts < 4) remaining.push(device)
        }
      }
    }
    await Notice.updateOne(
      { _id: note.id },
      remaining.length
        ? { pendingDevices: remaining, retryAt: new Date(Date.now() + 5000 * 2 ** note.attempts) }
        : { $unset: { retryAt: 1 }, $set: { pendingDevices: [] } }
    )
  }
}

export async function broadcast() {
  const job = await Broadcast.findOne({ state: 'queued' }).sort({ _id: 1 })
  if (!job) return
  const batch = await Batch.findOne({ broadcast: job._id })
  if (!batch) {
    await Broadcast.updateOne({ _id: job.id }, { state: 'completed', processed: job.total })
    return
  }
  const users = await userModel.distinct('_id', { _id: { $in: batch.recipients }, role: 'user', bannedAt: null })
  for (const userId of users) {
    await deliver({
      userId,
      type: 'announcement',
      entityId: job.id,
      dedupKey: 'broadcast:' + job.id,
      data: { title: job.title, body: job.body }
    })
  }
  const removed = await Batch.deleteOne({ _id: batch.id })
  if (removed.deletedCount) await Broadcast.updateOne({ _id: job.id }, { $inc: { processed: batch.recipients.length } })
}

export async function startNotifications() {
  const name = 'quiz-notifications'
  const connection = createRedisClient()
  const queue = new Queue(name, { connection })
  const worker = new Worker(
    name,
    async (job) => {
      if (job.name === 'schedule') return schedule(new Date(Number(job.id.split(':').at(-1)) || job.timestamp))
      if (job.name === 'broadcast') return broadcast()
      return dispatch()
    },
    { connection, concurrency: 5 }
  )
  worker.on('error', (err) => logger.warn('notification worker: ' + err.name))
  worker.on('failed', (job) => logger.warn('notification job failed: ' + job?.name))
  for (const [id, every] of [
    ['schedule', 60000],
    ['dispatch', 2000],
    ['broadcast', 5000]
  ]) {
    await queue.upsertJobScheduler(id, { every }, { name: id, opts: options })
  }
  return {
    close: async () => {
      await worker.close()
      await queue.close()
      connection.disconnect()
    }
  }
}
