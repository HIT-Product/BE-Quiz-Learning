import { Router } from 'express'
import studyActor from '../../middlewares/studyActor.middleware.js'

import { quizController } from '../../controllers/client/index.js'
import { validateMiddleware } from '../../middlewares/index.js'
import { quizValidation } from '../../validations/client/index.js'

const quizRouter = Router({ mergeParams: true })

quizRouter.use(studyActor)

quizRouter.post('/', validateMiddleware(quizValidation.generate), quizController.generate)
quizRouter.post('/submit', validateMiddleware(quizValidation.submit), quizController.submit)
quizRouter.get('/attempts/:attemptId', quizController.getResult)
quizRouter.get('/attempts/:attemptId/open', quizController.getOpenAttempt)

export default quizRouter
