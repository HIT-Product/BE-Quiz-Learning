import { Router } from 'express'
import Joi from 'joi'
import { rateLimitMiddleware, validateMiddleware } from '../../middlewares/index.js'
import { enqueuePathSteps } from '../../queues/learningPath.queue.js'
import { aiAvailable } from '../../services/client/flashcardAi.provider.js'
import { MAX_PATH_STEPS, MAX_STEP_CARDS, MIN_STEP_CARDS } from '../../services/client/learningPathContent.service.js'
import {
  createPathDraft, discardPathDraft, editPathCards, editPathOutline, listPathDrafts, queuePathSteps, readPathDraft, savePathDraft
} from '../../services/client/learningPathDraft.service.js'
import { ApiError, catchAsync, response } from '../../utils/index.js'

const router = Router()
const objectId = Joi.string().hex().length(24).required()
const uuid = Joi.string().guid({ version: 'uuidv4' }).required()
const revision = Joi.number().integer().min(0).required()
const text = (max) => Joi.string().trim().max(max).required()
const optionalText = (max) => Joi.string().trim().max(max).allow('')
const numberOfCards = Joi.number().integer().min(MIN_STEP_CARDS).max(MAX_STEP_CARDS)
const numberOfDecks = Joi.number().integer().min(1).max(MAX_PATH_STEPS)
const step = Joi.object({
  id: uuid, title: text(200), objective: text(500), topics: Joi.array().items(text(300)).unique().min(1).max(12).required(),
  cardCount: numberOfCards.required(), exactCards: numberOfCards.allow(null).default(null),
  sourceQuote: optionalText(700).default('')
})
const cards = Joi.array().items(Joi.object({
  front: text(500), back: text(1000), topic: Joi.number().integer().min(1).max(12).required(), quote: optionalText(700)
})).max(MAX_STEP_CARDS).required()
const limit = rateLimitMiddleware({ keyPrefix: 'learning-path-ai', max: 10, windowSec: 60 })
const enabled = (_req, _res, next) => next(aiAvailable() ? undefined : new ApiError(503, 'Tạo lộ trình bằng AI hiện chưa khả dụng.'))
const send = (res, data) => res.json(response(200, 'Thành công.', data))
const draftParams = Joi.object({ draftId: objectId })
const stepParams = draftParams.keys({ stepId: uuid })

router.get('/', catchAsync(async (req, res) => send(res, await listPathDrafts(req.user._id))))
router.post('/', enabled, limit, validateMiddleware({ body: Joi.object({
  requestId: uuid, goal: Joi.string().trim().min(3).max(1000).required(), level: optionalText(80), time: optionalText(200),
  sourceLanguage: optionalText(45), targetLanguage: optionalText(45), sourceText: optionalText(24000),
  exactDecks: numberOfDecks, exactCards: numberOfCards, maxDecks: numberOfDecks.required(),
  answers: Joi.array().items(Joi.object({ question: text(300), answer: optionalText(500).required() })).max(2),
  proceed: Joi.boolean().default(false), consent: Joi.boolean().valid(true).required()
}) }), catchAsync(async (req, res) => send(res, await createPathDraft(req.user._id, req.body))))

router.get('/:draftId', validateMiddleware({ params: draftParams }), catchAsync(async (req, res) =>
  send(res, await readPathDraft(req.user._id, req.params.draftId))))
router.put('/:draftId/outline', validateMiddleware({ params: draftParams, body: Joi.object({
  revision, title: text(200), sourceLanguage: text(45), targetLanguage: text(45), sourceText: optionalText(24000),
  steps: Joi.array().items(step).unique('id').min(1).max(MAX_PATH_STEPS).required(), acceptFewer: Joi.boolean()
}) }), catchAsync(async (req, res) => send(res, await editPathOutline(req.user._id, req.params.draftId, req.body))))
router.put('/:draftId/steps/:stepId/cards', validateMiddleware({ params: stepParams, body: Joi.object({
  revision, cards, acceptFewer: Joi.boolean()
}) }), catchAsync(async (req, res) => send(res, await editPathCards(req.user._id, req.params.draftId, req.params.stepId, req.body))))
router.post('/:draftId/generate', enabled, limit, validateMiddleware({ params: draftParams, body: Joi.object({
  revision, stepId: uuid.optional()
}) }), catchAsync(async (req, res) => send(res, await queuePathSteps(req.user._id, req.params.draftId, req.body, enqueuePathSteps))))
router.post('/:draftId/save', validateMiddleware({ params: draftParams, body: Joi.object({
  revision, requestId: uuid, title: text(200).optional(), description: optionalText(1000),
  visibility: Joi.string().valid('private', 'public'),
  steps: Joi.array().items(Joi.alternatives().try(Joi.object({ deckId: objectId }), Joi.object({ stepId: uuid })))
    .min(1).max(MAX_PATH_STEPS)
}) }), catchAsync(async (req, res) => send(res, await savePathDraft(req.user._id, req.params.draftId, req.body))))
router.delete('/:draftId', validateMiddleware({ params: draftParams }), catchAsync(async (req, res) => {
  await discardPathDraft(req.user._id, req.params.draftId)
  res.status(204).end()
}))

export default router
