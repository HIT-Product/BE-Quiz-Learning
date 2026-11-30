import { Router } from 'express'
import Joi from 'joi'

import { studyRoomController } from '../../controllers/client/index.js'
import { validateMiddleware, authMiddleware, rateLimitMiddleware } from '../../middlewares/index.js'
import { studyRoomValidation } from '../../validations/client/index.js'
import roomQuizService from '../../services/client/roomQuiz.service.js'
import { catchAsync, response } from '../../utils/index.js'

const studyRoomRouter = Router()

const createRoomRateLimit = rateLimitMiddleware({
  keyPrefix: 'study-room:create',
  max: 10,
  windowSec: 60 * 60,
  message: 'Ban tao phong qua nhanh. Hay thu lai sau.'
})

const joinRoomRateLimit = rateLimitMiddleware({
  keyPrefix: 'study-room:join',
  max: 10,
  windowSec: 60,
  message: 'Ban thu ma phong qua nhanh. Hay thu lai sau.'
})

studyRoomRouter.use(authMiddleware)

studyRoomRouter.get('/', validateMiddleware(studyRoomValidation.list), studyRoomController.list)
studyRoomRouter.post(
  '/',
  createRoomRateLimit,
  validateMiddleware(studyRoomValidation.create),
  studyRoomController.create
)
studyRoomRouter.post(
  '/join',
  joinRoomRateLimit,
  validateMiddleware(studyRoomValidation.joinByCode),
  studyRoomController.joinByCode
)
studyRoomRouter.patch(
  '/:id/reservation/cancel',
  validateMiddleware(studyRoomValidation.cancelReservation),
  studyRoomController.cancelReservation
)
studyRoomRouter.get('/:id', validateMiddleware(studyRoomValidation.roomIdParam), studyRoomController.getById)
studyRoomRouter.get(
  '/:id/messages',
  validateMiddleware(studyRoomValidation.listMessages),
  studyRoomController.listMessages
)
studyRoomRouter.get(
  '/:id/leaderboard',
  validateMiddleware(studyRoomValidation.roomIdParam),
  studyRoomController.leaderboard
)
studyRoomRouter.get('/:id/summary', validateMiddleware(studyRoomValidation.roomIdParam), studyRoomController.getSummary)
studyRoomRouter.post(
  '/:id/media-token',
  validateMiddleware(studyRoomValidation.roomIdParam),
  studyRoomController.mediaToken
)
studyRoomRouter.patch('/:id/close', validateMiddleware(studyRoomValidation.roomIdParam), studyRoomController.close)

const id = Joi.string().hex().length(24)
const roomQuizHandler = (action) => catchAsync(async (req, res) => {
  const data = await action(req.params.id, req.user._id, req.body)
  res.json(response(200, 'Đã cập nhật lượt học chung.', data))
})
const quizRoundBody = (body) => validateMiddleware({ ...studyRoomValidation.roomIdParam, body })
studyRoomRouter.get('/:id/quiz', validateMiddleware(studyRoomValidation.roomIdParam), roomQuizHandler(roomQuizService.get))
studyRoomRouter.post(
  '/:id/quiz',
  quizRoundBody(Joi.object({ deckId: id, retryRoundId: id }).xor('deckId', 'retryRoundId')),
  roomQuizHandler(roomQuizService.start)
)
studyRoomRouter.post(
  '/:id/quiz/submit',
  quizRoundBody(Joi.object({
    roundId: id.required(),
    answers: Joi.array().max(10).items(Joi.object({
      flashcardId: id.required(), answer: Joi.string().max(2000).allow('').required()
    })).unique('flashcardId').required()
  })),
  roomQuizHandler(roomQuizService.submit)
)
studyRoomRouter.post(
  '/:id/quiz/end',
  quizRoundBody(Joi.object({ roundId: id.required() })),
  roomQuizHandler(roomQuizService.end)
)

export default studyRoomRouter
