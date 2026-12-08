import { Router } from 'express'
import Joi from 'joi'
import { DECK_VISIBILITY, USER_ROLE } from '../../constants/index.js'
import { deckModel, sessionModel, userModel } from '../../models/index.js'
import reportModel from '../../models/report.model.js'
import { adminMiddleware, authMiddleware, validateMiddleware } from '../../middlewares/index.js'
import { createPremiumCode, MAX_OCR_IMAGES, premiumStatus, updatePremium } from '../../services/client/premium.service.js'
import { disconnectAccount } from '../../sockets/index.js'
import { ApiError, catchAsync, response } from '../../utils/index.js'

const router = Router()
const id = Joi.string().hex().length(24).required()
const days = Joi.number().integer().min(1).max(365)
const page = Joi.number().integer().min(1).max(10000).default(1)
const pageSize = 25
const target = Joi.object({ id })
const send = (res, data) => res.json(response(200, 'Thành công.', data))
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

async function list(model, filter, fields, currentPage) {
  const rows = await model.find(filter).select(fields).sort({ createdAt: -1, _id: -1 })
    .skip((currentPage - 1) * pageSize).limit(pageSize + 1).lean()
  return { items: rows.slice(0, pageSize), hasMore: rows.length > pageSize }
}

router.use(authMiddleware, adminMiddleware)
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})

router.get('/users', validateMiddleware({ query: Joi.object({
  page, q: Joi.string().trim().max(100)
}) }), catchAsync(async (req, res) => {
  const { q, page: currentPage } = req.validatedQuery
  const filter = !q ? {} : /^[a-f0-9]{24}$/i.test(q)
    ? { _id: q }
    : { $or: ['email', 'username', 'displayName'].map((field) => ({ [field]: { $regex: escapeRegex(q), $options: 'i' } })) }
  const data = await list(userModel, filter,
    'email username displayName role bannedAt premiumUntil premiumDailyLimit premiumCardLimit premiumImageLimit aiUsage', currentPage)
  data.items = data.items.map(({ aiUsage, ...user }) => ({ ...user, plan: premiumStatus({ ...user, aiUsage }) }))
  send(res, data)
}))

router.patch('/users/:id/ban', validateMiddleware({
  params: target, body: Joi.object({ banned: Joi.boolean().required() })
}), catchAsync(async (req, res) => {
  const { banned } = req.body
  const user = await userModel.findOneAndUpdate({ _id: req.params.id, role: { $ne: USER_ROLE.ADMIN } },
    { $set: { bannedAt: banned ? new Date() : null } }, { new: true }).select('bannedAt')
  if (!user) throw new ApiError(404, 'Không tìm thấy tài khoản có thể kiểm duyệt.')
  if (banned) {
    disconnectAccount(user._id)
    await sessionModel.deleteMany({ userId: user._id })
  }
  send(res, user)
}))

router.patch('/users/:id/premium', validateMiddleware({
  params: target,
  body: Joi.object({
    durationDays: days,
    dailyLimit: Joi.number().integer().min(10).max(100).allow(null),
    cardLimit: Joi.number().integer().min(50).max(100).allow(null),
    imageLimit: Joi.number().integer().min(1).max(MAX_OCR_IMAGES).allow(null)
  }).or('durationDays', 'dailyLimit', 'cardLimit', 'imageLimit')
}), catchAsync(async (req, res) => send(res, await updatePremium(req.params.id, req.body))))

router.post('/premium-codes', validateMiddleware({ body: Joi.object({
  durationDays: days.required(),
  validDays: days.required(),
  maxUses: Joi.number().integer().min(1).max(1000).default(1)
}) }), catchAsync(async (req, res) => send(res, await createPremiumCode(req.user._id, req.body))))

router.get('/decks', validateMiddleware({ query: Joi.object({
  page, q: Joi.string().trim().max(100)
}) }), catchAsync(async (req, res) => {
  const { q, page: currentPage } = req.validatedQuery
  const filter = !q ? {} : /^[a-f0-9]{24}$/i.test(q)
    ? { _id: q }
    : { title: { $regex: escapeRegex(q), $options: 'i' } }
  send(res, await list(deckModel, filter, 'title ownerId visibility cardCount moderationHidden', currentPage))
}))

router.patch('/decks/:id/moderation', validateMiddleware({
  params: target, body: Joi.object({ hidden: Joi.boolean().required() })
}), catchAsync(async (req, res) => {
  const { hidden } = req.body
  const deck = await deckModel.findByIdAndUpdate(req.params.id, { $set: {
    moderationHidden: hidden,
    ...(hidden && { visibility: DECK_VISIBILITY.PRIVATE })
  } }, { new: true }).select('title visibility moderationHidden')
  if (!deck) throw new ApiError(404, 'Không tìm thấy bộ thẻ.')
  send(res, deck)
}))

router.get('/reports', validateMiddleware({ query: Joi.object({
  page, status: Joi.string().valid('pending', 'resolved', 'dismissed').default('pending')
}) }), catchAsync(async (req, res) => {
  const { page: currentPage, status } = req.validatedQuery
  send(res, await list(reportModel, { status }, null, currentPage))
}))

router.patch('/reports/:id', validateMiddleware({
  params: target, body: Joi.object({ status: Joi.string().valid('resolved', 'dismissed').required() })
}), catchAsync(async (req, res) => {
  const report = await reportModel.findOneAndUpdate({ _id: req.params.id, status: 'pending' }, {
    $set: { status: req.body.status, reviewedBy: req.user._id, reviewedAt: new Date() }
  }, { new: true })
  if (!report) throw new ApiError(409, 'Báo cáo không còn chờ xử lý.')
  send(res, report)
}))

export default router
