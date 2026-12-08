import { Router } from 'express'
import Joi from 'joi'
import { DECK_VISIBILITY } from '../../constants/index.js'
import { deckModel, userModel } from '../../models/index.js'
import reportModel from '../../models/report.model.js'
import { authMiddleware, rateLimitMiddleware, validateMiddleware } from '../../middlewares/index.js'
import { ApiError, catchAsync, response } from '../../utils/index.js'

const router = Router()
router.post('/', authMiddleware, rateLimitMiddleware({ keyPrefix: 'reports', max: 10, windowSec: 3600 }),
  validateMiddleware({ body: Joi.object({
    targetType: Joi.string().valid('user', 'deck').required(),
    targetId: Joi.string().hex().length(24).lowercase().required(),
    reason: Joi.string().trim().min(5).max(500).required()
  }) }),
  catchAsync(async (req, res) => {
    const { targetType, targetId, reason } = req.body
    const reporterId = req.user._id
    const target = targetType === 'user'
      ? await userModel.exists({ _id: targetId })
      : await deckModel.exists({ _id: targetId, visibility: DECK_VISIBILITY.PUBLIC })
    if (!target) throw new ApiError(404, 'Không tìm thấy nội dung cần báo cáo.')
    if (targetType === 'user' && String(reporterId) === targetId) {
      throw new ApiError(400, 'Bạn không thể tự báo cáo tài khoản của mình.')
    }
    try {
      const report = await reportModel.create({ reporterId, targetType, targetId, reason })
      res.status(201).json(response(201, 'Đã gửi báo cáo.', { id: report.id }))
    } catch (error) {
      if (error.code === 11000) throw new ApiError(409, 'Bạn đã gửi báo cáo đang chờ xử lý cho mục này.')
      throw error
    }
  })
)

export default router
