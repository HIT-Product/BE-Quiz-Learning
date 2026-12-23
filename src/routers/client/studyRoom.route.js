import { Router } from 'express'
import Joi from 'joi'

import { studyRoomController } from '../../controllers/client/index.js'
import { validateMiddleware, authMiddleware, rateLimitMiddleware } from '../../middlewares/index.js'
import { studyRoomValidation } from '../../validations/client/index.js'
import { withRoomMutation } from '../../sockets/utils/roomMutationLock.js'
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

const moderateLimit = rateLimitMiddleware({ keyPrefix: 'study-room:moderate', max: 30, windowSec: 60 })
const bulkLimit = rateLimitMiddleware({ keyPrefix: 'study-room:bulk-approval', max: 5, windowSec: 60 })
const roomParams = validateMiddleware(studyRoomValidation.roomIdParam)

studyRoomRouter.get('/mine/active', studyRoomController.owned)
studyRoomRouter.get('/join-requests/me', studyRoomController.ownRequest)
studyRoomRouter.get('/:id/join-requests/me', roomParams, studyRoomController.ownRequest)
studyRoomRouter.get('/:id/join-requests', roomParams, studyRoomController.requestList)
studyRoomRouter.delete('/:id/join-requests/me', roomParams, studyRoomController.cancelRequest)
studyRoomRouter.patch('/:id/join-requests/approve-all', bulkLimit, roomParams, studyRoomController.decide)
studyRoomRouter.patch('/:id/join-requests/:requestId', moderateLimit, validateMiddleware({
  params: Joi.object({ id: Joi.string().hex().length(24).required(), requestId: Joi.string().hex().length(24).required() }),
  body: Joi.object({ accept: Joi.boolean().strict().required() })
}), studyRoomController.decide)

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
  const run = () => action(req.params.id, req.user._id, req.body, { sessionId: req.user.sessionId, deviceId: req.get('x-device-id') })
  const data = await (req.method === 'GET' ? run() : withRoomMutation(run))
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
