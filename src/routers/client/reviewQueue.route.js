import { Router } from 'express'
import { authMiddleware } from '../../middlewares/index.js'
import { getDueCards } from '../../services/client/reviewQueue.service.js'
import { catchAsync, response } from '../../utils/index.js'

const router = Router()
router.get('/due', authMiddleware, catchAsync(async (req, res) => {
  res.set('Cache-Control', 'no-store')
  res.json(response(200, 'Thành công.', await getDueCards(req.user._id)))
}))

export default router
