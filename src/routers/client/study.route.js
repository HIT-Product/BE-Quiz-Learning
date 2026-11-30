import { Router } from 'express'
import { clearGuestCookie, guestCookieFilter, peekStudyActor } from '../../middlewares/studyActor.middleware.js'
import { claimGuestStudy } from '../../services/client/guestStudy.service.js'
import { catchAsync } from '../../utils/index.js'

import { studyController } from '../../controllers/client/index.js'
import { authMiddleware, validateMiddleware } from '../../middlewares/index.js'
import { studyValidation } from '../../validations/client/index.js'

const studyRouter = Router({ mergeParams: true })

studyRouter.post('/claim', authMiddleware, catchAsync(async (req, res) => {
  const guestId = await claimGuestStudy(guestCookieFilter(req), req.user._id)
  clearGuestCookie(res)
  res.json({ guestId: guestId ?? null })
}))
studyRouter.put('/cards/:cardId/star', authMiddleware, validateMiddleware(studyValidation.star), studyController.setStar)
studyRouter.use(peekStudyActor)

studyRouter.get('/', validateMiddleware(studyValidation.start), studyController.startSession)
studyRouter.get('/deck', studyController.getStudyDeck)
studyRouter.post('/cards/:cardId/review', validateMiddleware(studyValidation.review), studyController.reviewCard)

export default studyRouter
