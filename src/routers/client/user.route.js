import { Router } from 'express'
import Joi from 'joi'
import { catchAsync, response } from '../../utils/index.js'
import { rateLimitMiddleware } from '../../middlewares/index.js'
import { getPremiumStatus, redeemPremiumCode } from '../../services/client/premium.service.js'

import { userController } from '../../controllers/client/index.js'
import { userValidation } from '../../validations/client/index.js'
import { validateMiddleware, authMiddleware, uploadAvatarMiddleware } from '../../middlewares/index.js'

const userRouter = Router()

userRouter.use(authMiddleware)
userRouter.get(
  '/username-available',
  validateMiddleware(userValidation.usernameAvailable),
  userController.checkUsernameAvailable
)
userRouter.get('/me', userController.getMe)
userRouter.get('/me/premium', catchAsync(async (req, res) => {
  res.set('Cache-Control', 'no-store')
  res.json(response(200, 'Thành công.', await getPremiumStatus(req.user._id)))
}))
userRouter.post('/me/premium/redeem',
  rateLimitMiddleware({ keyPrefix: 'premium-redeem', max: 10, windowSec: 60 }),
  validateMiddleware({ body: Joi.object({ code: Joi.string().trim().hex().length(36).required() }) }),
  catchAsync(async (req, res) => {
    res.json(response(200, 'Đã kích hoạt Premium.', await redeemPremiumCode(req.user._id, req.body.code)))
  })
)
userRouter.put('/me', validateMiddleware(userValidation.updateProfile), userController.updateMe)
userRouter.put(
  '/me/username',
  validateMiddleware(userValidation.updateUsername),
  userController.updateUsername
)
userRouter.put(
  '/me/privacy',
  validateMiddleware(userValidation.updatePrivacy),
  userController.updatePrivacy
)
userRouter.post('/me/avatar', uploadAvatarMiddleware, userController.uploadAvatar)
userRouter.delete('/me/avatar', userController.removeAvatar)

export default userRouter
