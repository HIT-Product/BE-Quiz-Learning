import { Router } from 'express'
import Joi from 'joi'
import multer from 'multer'

import { rateLimitMiddleware, validateMiddleware } from '../../middlewares/index.js'
import { ApiError, catchAsync, response } from '../../utils/index.js'
import { aiAvailable } from '../../services/client/flashcardAi.provider.js'
import { getPremiumStatus, MAX_OCR_IMAGES, useFlashcardAi } from '../../services/client/premium.service.js'
import { availableDirections, findTranslations, warmDictionary } from '../../services/client/flashcardDictionary.service.js'
import { extractDocument } from '../../services/client/flashcardDocuments.service.js'
import { commitDraft, createDraft, getDraft, groupImageDocuments, ownedDeck, regenerate, saveDocument } from '../../services/client/flashcardAi.service.js'

const router = Router({ mergeParams: true })
const maxDraftCards = 100
const objectId = Joi.string().hex().length(24).required()
const draftParams = Joi.object({ deckId: objectId, draftId: objectId })
const cardFields = {
  id: objectId,
  front: Joi.string().trim().max(500).required(),
  back: Joi.string().trim().max(1000).required()
}
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 1, fieldSize: 16 } }).single('file')
const requireAi = (_req, _res, next) => next(aiAvailable() ? undefined : new ApiError(503, 'Tạo thẻ bằng AI hiện chưa khả dụng.'))
const documentsAvailable = () => aiAvailable() && process.env.FLASHCARD_AI_DOCUMENTS_ENABLED !== 'false'
const aiLimit = rateLimitMiddleware({ keyPrefix: 'flashcard-ai', max: 10, windowSec: 60 })
const documentLimit = rateLimitMiddleware({ keyPrefix: 'flashcard-ai-image-upload', max: 30, windowSec: 60 })
const send = (res, data) => res.json(response(200, 'Thành công.', data))

router.get('/ai-capabilities', catchAsync(async (req, res) => {
  res.set('Cache-Control', 'no-store')
  await ownedDeck(req.params.deckId, req.user._id)
  warmDictionary()
  send(res, { ai: aiAvailable(), dictionary: availableDirections(), documents: documentsAvailable(),
    limits: await getPremiumStatus(req.user._id) })
}))

router.get('/dictionary', validateMiddleware({ query: Joi.object({
  q: Joi.string().trim().min(1).max(100).required(),
  direction: Joi.string().valid('en-vi', 'vi-en').required(),
  suggest: Joi.boolean().default(false)
}) }), catchAsync(async (req, res) => {
  await ownedDeck(req.params.deckId, req.user._id)
  const { q, direction, suggest } = req.validatedQuery
  const results = await findTranslations(q, direction, { suggest, allowVariants: true }).catch(() => null)
  if (!results) throw new ApiError(503, 'Tra từ theo chiều này hiện chưa khả dụng.')
  send(res, results)
}))

router.post('/ai-documents', requireAi, documentLimit, catchAsync(async (req, res, next) => {
  if (!documentsAvailable()) throw new ApiError(503, 'Tạo thẻ từ tài liệu hiện chưa khả dụng.')
  await ownedDeck(req.params.deckId, req.user._id)
  upload(req, res, (error) => {
    if (error) next(new ApiError(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400, 'Chỉ tải một tài liệu tối đa 10 MB.'))
    else next()
  })
}), catchAsync(async (req, res) => {
  const document = await extractDocument(req.file, { ocrConsent: req.body?.ocrConsent === 'true' })
  send(res, await saveDocument(req.params.deckId, req.user._id, document))
}))

router.post('/ai-documents/group', requireAi, aiLimit, validateMiddleware({ body: Joi.object({
  documentIds: Joi.array().items(objectId.lowercase()).min(2).max(MAX_OCR_IMAGES).unique().required()
}) }), catchAsync(async (req, res) => {
  if (!documentsAvailable()) throw new ApiError(503, 'Tạo thẻ từ tài liệu hiện chưa khả dụng.')
  const { imageLimit } = await getPremiumStatus(req.user._id)
  send(res, await groupImageDocuments(req.params.deckId, req.user._id, req.body.documentIds, imageLimit))
}))

router.post('/ai-drafts', requireAi, aiLimit, validateMiddleware({ body: Joi.object({
  mode: Joi.string().valid('notes', 'topic', 'document').required(),
  type: Joi.string().valid('qa', 'vocabulary').required(),
  count: Joi.number().integer().min(1).max(maxDraftCards).default(10),
  level: Joi.string().valid('A1', 'A2', 'B1', 'B2', 'C1', 'C2'),
  withExample: Joi.boolean().default(false),
  consent: Joi.boolean().valid(true).required(),
  content: Joi.when('mode', {
    is: 'document', then: Joi.forbidden(),
    otherwise: Joi.string().trim().min(1).max(24000).required()
  }),
  documentId: Joi.when('mode', { is: 'document', then: objectId, otherwise: Joi.forbidden() }),
  indices: Joi.when('mode', {
    is: 'document', then: Joi.array().items(Joi.number().integer().min(0).max(199)).min(1).unique().required(),
    otherwise: Joi.forbidden()
  })
}) }), catchAsync(async (req, res) => {
  if (req.body.mode === 'document' && !documentsAvailable()) {
    throw new ApiError(503, 'Tạo thẻ từ tài liệu hiện chưa khả dụng.')
  }
  send(res, await useFlashcardAi(req.user._id, req.body.count,
    ({ imageLimit }) => createDraft(req.params.deckId, req.user._id, req.body, imageLimit)))
}))

router.get('/ai-drafts/:draftId', validateMiddleware({ params: draftParams }), catchAsync(async (req, res) => {
  res.set('Cache-Control', 'no-store')
  send(res, await getDraft(req.params.deckId, req.user._id, req.params.draftId))
}))

router.post('/ai-drafts/:draftId/regenerate', requireAi, aiLimit, validateMiddleware({
  params: draftParams, body: Joi.object(cardFields)
}), catchAsync(async (req, res) => {
  send(res, await useFlashcardAi(req.user._id, 1,
    () => regenerate(req.params.deckId, req.user._id, req.params.draftId, req.body)))
}))

router.post('/ai-drafts/:draftId/commit', validateMiddleware({
  params: draftParams,
  body: Joi.object({ cards: Joi.array().items(Joi.object({
    ...cardFields,
    example: Joi.string().trim().max(500).allow('').default(''),
    ipa: Joi.string().trim().max(100).allow('').default(''),
    allowDuplicate: Joi.boolean().default(false)
  })).unique('id').min(1).max(maxDraftCards).required() })
}), catchAsync(async (req, res) => {
  send(res, await commitDraft(req.params.deckId, req.user._id, req.params.draftId, req.body.cards))
}))

export default router
