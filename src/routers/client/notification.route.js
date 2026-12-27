import { Router } from 'express'
import Joi from 'joi'
import { notificationModel as Notice } from '../../models/index.js'
import { Device, Preferences } from '../../models/notificationDelivery.model.js'
import { authMiddleware, validateMiddleware } from '../../middlewares/index.js'
import { ApiError, catchAsync, response } from '../../utils/index.js'
import { describe, defaultChannels, groups, validEndpoint } from '../../services/client/notificationRules.js'
import { refresh } from '../../services/client/notificationDelivery.js'

const router = Router()
const id = Joi.string().hex().length(24)
const byId = validateMiddleware({ params: Joi.object({ id: id.required() }) })
const send = (res, data) => res.set('Cache-Control', 'no-store').json(response(200, 'Thành công.', data))
const inbox = (req) => ({ userId: req.user._id, inbox: { $ne: false } })
router.use(authMiddleware)
router.get(
  '/count',
  catchAsync(async (req, res) => {
    send(res, { unreadCount: await Notice.countDocuments({ ...inbox(req), readAt: null }) })
  })
)

router.get(
  '/',
  validateMiddleware({ query: Joi.object({ cursor: id, unread: Joi.boolean() }) }),
  catchAsync(async (req, res) => {
    const { cursor, unread } = req.validatedQuery
    const filter = inbox(req)
    const [rows, unreadCount] = await Promise.all([
      Notice.find({ ...filter, ...(cursor && { _id: { $lt: cursor } }), ...(unread && { readAt: null }) })
        .sort({ _id: -1 })
        .limit(21)
        .populate('actorId', 'displayName')
        .lean(),
      Notice.countDocuments({ ...filter, readAt: null })
    ])
    send(res, {
      items: rows.slice(0, 20).map(describe),
      unreadCount,
      nextCursor: rows.length > 20 ? rows[19]._id : null
    })
  })
)

router.patch(
  '/read-all',
  validateMiddleware({ body: Joi.object({ through: id.required() }).required() }),
  catchAsync(async (req, res) => {
    const result = await Notice.updateMany(
      { ...inbox(req), readAt: null, _id: { $lte: req.body.through } },
      { readAt: new Date() }
    )
    if (result.modifiedCount) refresh(req.user._id)
    send(res, { count: result.modifiedCount })
  })
)
router.patch(
  '/:id/read',
  byId,
  catchAsync(async (req, res) => {
    const result = await Notice.updateOne({ ...inbox(req), _id: req.params.id, readAt: null }, { readAt: new Date() })
    if (result.modifiedCount) refresh(req.user._id)
    send(res, { count: result.modifiedCount })
  })
)

const pair = Joi.object({ inbox: Joi.boolean().strict().required(), push: Joi.boolean().strict().required() })
const preferences = Joi.object({
  channels: Joi.object(Object.fromEntries(groups.map((group) => [group, pair]))).min(1),
  time: Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d$/)
})
  .min(1)
  .required()
router.get(
  '/preferences',
  catchAsync(async (req, res) => {
    const pref = await Preferences.findOne({ userId: req.user._id }).lean()
    send(res, { time: pref?.time || '20:00', channels: pref?.channels || defaultChannels() })
  })
)
router.patch(
  '/preferences',
  validateMiddleware({ body: preferences }),
  catchAsync(async (req, res) => {
    const userId = req.user._id
    await Preferences.updateOne(
      { userId },
      { $setOnInsert: { userId, channels: defaultChannels(), time: '20:00' } },
      { upsert: true }
    )
    const fields = req.body.time ? { time: req.body.time } : {}
    for (const [group, value] of Object.entries(req.body.channels || {})) fields['channels.' + group] = value
    const pref = await Preferences.findOneAndUpdate({ userId }, { $set: fields }, { returnDocument: 'after' }).lean()
    refresh(userId)
    send(res, { time: pref.time, channels: pref.channels })
  })
)

router.get('/push/public-key', (req, res) =>
  send(res, {
    publicKey: process.env.VAPID_PRIVATE_KEY && process.env.VAPID_SUBJECT ? process.env.VAPID_PUBLIC_KEY : null
  })
)
router.get(
  '/push/subscriptions/:id',
  byId,
  catchAsync(async (req, res) => {
    const found = await Device.exists({ _id: req.params.id, userId: req.user._id, sessionId: req.user.sessionId })
    send(res, { active: Boolean(found) })
  })
)
const subscription = Joi.object({
  deviceId: Joi.string().guid().required(),
  endpoint: Joi.string().max(2048).required(),
  keys: Joi.object({
    p256dh: Joi.string()
      .pattern(/^[\w-]{87}$/)
      .required(),
    auth: Joi.string()
      .pattern(/^[\w-]{22}$/)
      .required()
  }).required()
}).required()
router.put(
  '/push/subscriptions',
  validateMiddleware({ body: subscription }),
  catchAsync(async (req, res) => {
    const { endpoint, keys, deviceId } = req.body
    if (!validEndpoint(endpoint)) throw new ApiError(400, 'Dịch vụ thông báo chưa được hỗ trợ.')
    const userId = req.user._id
    const device = await Device.findOneAndUpdate(
      { endpoint },
      { userId, sessionId: req.user.sessionId, deviceId, keys },
      { upsert: true, returnDocument: 'after' }
    )
    await Device.deleteMany({ userId, deviceId, _id: { $ne: device._id } })
    send(res, { id: device._id })
  })
)
router.delete(
  '/push/subscriptions/:id',
  byId,
  catchAsync(async (req, res) => {
    await Device.deleteOne({ _id: req.params.id, userId: req.user._id })
    send(res, {})
  })
)
router.get(
  '/:id',
  byId,
  catchAsync(async (req, res) => {
    const note = await Notice.findOne({ userId: req.user._id, _id: req.params.id })
      .populate('actorId', 'displayName')
      .lean()
    if (!note) throw new ApiError(404, 'Không tìm thấy thông báo.')
    send(res, describe(note))
  })
)
export default router
