import { Router } from 'express'
import { extname } from 'node:path'
import Joi from 'joi'
import multer from 'multer'
import { authMiddleware, rateLimitMiddleware, validateMiddleware } from '../../middlewares/index.js'
import { aiAvailable } from '../../services/client/flashcardAi.provider.js'
import {
  createManualPath, discoverLearningPaths, getPublishedPath, listBookmarkedPaths, listLearningPaths,
  listPendingGeneratedPaths, saveGeneratedPath, setPathBookmark, suggestLearningPath
} from '../../services/client/learningPath.service.js'
import { getImageMime, readImageText, requireOcrConsent } from '../../services/client/flashcardOcr.service.js'
import { ApiError, catchAsync, response } from '../../utils/index.js'
import learningPathDraftRouter from './learningPathDraft.route.js'
import { listPathDrafts } from '../../services/client/learningPathDraft.service.js'

const router = Router()
const title = Joi.string().trim().max(200).required()
const description = Joi.string().trim().max(1000).allow('').default('')
const requestId = Joi.string().guid({ version: 'uuidv4' }).required()
const objectId = Joi.string().hex().length(24).lowercase().required()
const visibility = Joi.string().valid('private', 'public').default('private')
const language = Joi.string().trim().max(45)
const aiLimit = rateLimitMiddleware({ keyPrefix: 'flashcard-ai', max: 10, windowSec: 60 })
const imageLimit = rateLimitMiddleware({ keyPrefix: 'flashcard-ai-image-upload', max: 30, windowSec: 60 })
const upload = multer({ storage: multer.memoryStorage(), limits: {
  fileSize: 10 * 1024 * 1024, files: 1, fields: 1, fieldSize: 16
} }).single('file')
const send = (res, data) => res.json(response(200, 'Thành công.', data))

router.use(authMiddleware, (_req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})
router.use('/ai-drafts', learningPathDraftRouter)

router.get('/', catchAsync(async (req, res) => {
  const [paths, pending, drafts] = await Promise.all([
    listLearningPaths(req.user._id), listPendingGeneratedPaths(req.user._id), listPathDrafts(req.user._id)
  ])
  send(res, { paths, pending, drafts, ai: aiAvailable() })
}))

router.post('/', validateMiddleware({ body: Joi.object({
  title, description, requestId, visibility, deckIds: Joi.array().items(objectId).min(1).max(30).unique().required()
}) }), catchAsync(async (req, res) => {
  const path = await createManualPath(req.user._id, req.body)
  send(res, { _id: path._id })
}))

router.get('/public', validateMiddleware({ query: Joi.object({
  q: Joi.string().trim().max(100).allow('').default(''),
  page: Joi.number().integer().min(1).max(200).default(1),
  limit: Joi.number().integer().min(1).max(24).default(8)
}) }), catchAsync(async (req, res) => {
  send(res, await discoverLearningPaths(req.user._id, req.validatedQuery))
}))

router.get('/public/:pathId', validateMiddleware({ params: Joi.object({ pathId: objectId }) }), catchAsync(async (req, res) => {
  send(res, await getPublishedPath(req.user._id, req.params.pathId))
}))

router.get('/saved', catchAsync(async (req, res) => {
  send(res, await listBookmarkedPaths(req.user._id))
}))

router.put('/:pathId/bookmark', validateMiddleware({
  params: Joi.object({ pathId: objectId }),
  body: Joi.object({ saved: Joi.boolean().required() })
}), catchAsync(async (req, res) => {
  await setPathBookmark(req.user._id, req.params.pathId, req.body.saved)
  send(res, { saved: req.body.saved })
}))

router.post('/ai-image', imageLimit, (req, res, next) => {
  if (!aiAvailable() || process.env.FLASHCARD_AI_DOCUMENTS_ENABLED === 'false') {
    return next(new ApiError(503, 'Tạo lộ trình từ ảnh hiện chưa khả dụng.'))
  }
  upload(req, res, (error) => next(error
    ? new ApiError(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400, 'Chỉ tải một ảnh tối đa 10 MB.')
    : undefined))
}, catchAsync(async (req, res) => {
  requireOcrConsent(req.body?.ocrConsent === 'true')
  const file = req.file
  const mime = file && getImageMime(extname(file.originalname).toLowerCase(), file.buffer)
  if (!mime) throw new ApiError(400, 'Hãy chọn ảnh JPG, PNG hoặc WebP hợp lệ.')
  const text = await readImageText(file.buffer, mime)
  if (!text) throw new ApiError(422, 'Không tìm thấy văn bản trong ảnh.')
  send(res, { text })
}))

router.post('/ai-preview', aiLimit,
  validateMiddleware({ body: Joi.object({
    goal: Joi.string().trim().min(3).max(1000).required(),
    level: Joi.string().valid('Mới bắt đầu', 'Trung cấp', 'Nâng cao').required(),
    steps: Joi.number().integer().min(2).max(10).required(),
    sourceLanguage: language,
    targetLanguage: language,
    sourceText: Joi.string().trim().max(24000),
    consent: Joi.boolean().valid(true).required()
  }) }), catchAsync(async (req, res) => {
    send(res, await suggestLearningPath(req.body))
  }))

router.post('/ai-save', validateMiddleware({ body: Joi.object({
  requestId, title, description, visibility,
  steps: Joi.array().items(Joi.alternatives().try(Joi.object({ deckId: objectId }), Joi.object({
    title, description, cards: Joi.array().items(Joi.object({
      front: Joi.string().trim().max(500).required(), back: Joi.string().trim().max(1000).required()
    })).min(3).max(8).required()
  }))).min(1).max(30).required()
}) }), catchAsync(async (req, res) => {
  send(res, await saveGeneratedPath(req.user._id, req.body))
}))

router.post('/ai-resume', validateMiddleware({ body: Joi.object({ requestId }) }), catchAsync(async (req, res) => {
  send(res, await saveGeneratedPath(req.user._id, { requestId: req.body.requestId }))
}))

export default router
