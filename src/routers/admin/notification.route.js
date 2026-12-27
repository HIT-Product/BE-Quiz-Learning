import { Router } from 'express'
import Joi from 'joi'
import { userModel } from '../../models/index.js'
import { Broadcast, Batch } from '../../models/notificationDelivery.model.js'
import { adminMiddleware, authMiddleware, validateMiddleware } from '../../middlewares/index.js'
import { catchAsync, response, ApiError } from '../../utils/index.js'

const router = Router()
router.use(authMiddleware, adminMiddleware)
const send = (res, data) => res.json(response(200, 'Thành công.', data))
const body = Joi.object({
  audience: Joi.string().valid('all', 'premium', 'free', 'individual').required(),
  account: Joi.string()
    .trim()
    .max(254)
    .when('audience', { is: 'individual', then: Joi.required(), otherwise: Joi.forbidden() }),
  title: Joi.string().trim().max(100).required(),
  body: Joi.string().trim().max(1000).required()
}).required()
function recipients({ audience, account }) {
  const filter = { role: 'user', bannedAt: null }
  const now = new Date()
  if (audience === 'premium') filter.premiumUntil = { $gt: now }
  if (audience === 'free') filter.$or = [{ premiumUntil: null }, { premiumUntil: { $lte: now } }]
  if (audience === 'individual') {
    if (/^[a-f0-9]{24}$/i.test(account)) filter._id = account
    else filter.email = account.toLowerCase()
  }
  return filter
}
router.post(
  '/preview',
  validateMiddleware({ body }),
  catchAsync(async (req, res) => {
    const filter = recipients(req.body)
    const total = await userModel.countDocuments(filter)
    const target = req.body.account && (await userModel.findOne(filter).select('displayName email').lean())
    send(res, { total, target })
  })
)

router.post(
  '/',
  validateMiddleware({ body: body.keys({ requestId: Joi.string().guid().required() }) }),
  catchAsync(async (req, res) => {
    const author = req.user._id
    const { requestId, title, body, audience } = req.body
    let record
    try {
      record = await Broadcast.create({ requestId, title, body, audience, author })
    } catch (err) {
      if (err.code !== 11000) throw err
      return send(res, await Broadcast.findOne({ author, requestId }))
    }
    const broadcast = record.id
    try {
      let recipientsBatch = []
      let total = 0
      for await (const user of userModel.find(recipients(req.body)).select('_id').lean().cursor()) {
        recipientsBatch.push(user._id)
        total++
        if (recipientsBatch.length === 100) {
          await Batch.create({ broadcast, recipients: recipientsBatch })
          recipientsBatch = []
        }
      }
      if (!total) throw new ApiError(409, 'Không còn người nhận phù hợp.')
      if (recipientsBatch.length) await Batch.create({ broadcast, recipients: recipientsBatch })
      record.total = total
      record.state = 'queued'
      await record.save()
      send(res, record)
    } catch (error) {
      await Broadcast.updateOne({ _id: broadcast }, { state: 'failed' })
      await Batch.deleteMany({ broadcast })
      throw error
    }
  })
)
router.get(
  '/',
  catchAsync(async (req, res) => {
    const items = await Broadcast.find()
      .sort({ _id: -1 })
      .limit(50)
      .populate({ path: 'author', model: userModel, select: 'displayName' })
      .lean()
    send(res, { items })
  })
)
export default router
