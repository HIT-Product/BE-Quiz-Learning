import { randomUUID } from 'node:crypto'
import draftModel from '../../models/learningPathDraft.model.js'
import { ApiError } from '../../utils/index.js'
import { saveGeneratedPath } from './learningPath.service.js'
import { decodeStepCards, exactDeckCount, MIN_STEP_CARDS, planLearningPath, writeLearningPathCards } from './learningPathContent.service.js'

const ONE_DAY = 86400000
const STALE_JOB_MS = 10 * 60000
const owned = (ownerId, _id) => ({ ownerId, _id, expiresAt: { $gt: new Date() } })
const conflict = () => new ApiError(409, 'Bản nháp đã thay đổi. Hãy tải lại bản mới nhất.')
const busy = ({ status }) => status === 'queued' || status === 'running'
const generationFields = ({ title, objective, topics, cardCount, exactCards, sourceQuote }) =>
  JSON.stringify([title, objective, topics, cardCount, exactCards, sourceQuote])
const view = ({ _id, requestId, revision, outline, steps, expiresAt, input, saveInput, pathId }) => ({
  _id, revision, ...outline, steps: steps.map(({ jobId: _jobId, reviewPending: _reviewPending, ...step }) => ({
    ...step, retryable: busy(step) && step.queuedAt < Date.now() - STALE_JOB_MS
  })),
  expiresAt, requestId, sourceText: input.sourceText, locked: Boolean(saveInput), pathId
})

async function findDraft(ownerId, id) {
  const draft = await draftModel.findOne(owned(ownerId, id)).lean()
  if (!draft) throw new ApiError(404, 'Bản nháp không còn khả dụng.')
  return draft
}

export async function listPathDrafts(ownerId) {
  return draftModel.find({ ownerId, expiresAt: { $gt: new Date() }, pathId: { $exists: false } })
    .select('outline.title expiresAt').sort({ updatedAt: -1 }).limit(30).lean()
}

export async function createPathDraft(ownerId, input) {
  const { requestId } = input
  const original = await draftModel.findOne({ ownerId, requestId, expiresAt: { $gt: new Date() } }).lean()
  if (original) return view(original)
  const exact = exactDeckCount(input)
  if (exact !== null && (exact < 1 || exact > input.maxDecks)) {
    throw new ApiError(400, `Số bộ yêu cầu cần nằm trong khoảng 1–${input.maxDecks}.`)
  }
  const result = await planLearningPath(input)
  if (result.questions) return result
  const { steps, ...outline } = result
  try {
    const draft = await draftModel.create({
      ownerId, requestId, input, outline: { ...outline, exactDecks: exact },
      steps: steps.map((step) => ({ ...step, id: randomUUID(), status: 'draft', cards: [] })),
      expiresAt: new Date(Date.now() + ONE_DAY)
    })
    return view(draft.toObject())
  } catch (error) {
    if (error.code !== 11000) throw error
    const draft = await draftModel.findOne({ ownerId, requestId, expiresAt: { $gt: new Date() } }).lean()
    if (!draft) throw conflict()
    return view(draft)
  }
}

export async function readPathDraft(ownerId, id) {
  return view(await findDraft(ownerId, id))
}

async function updateDraft(ownerId, id, revision, change) {
  // A worker may finish between read and write. Retry using fresh worker state
  // as long as the revision of the user's edits is still the one they submitted.
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const draft = await findDraft(ownerId, id)
    if (draft.revision !== revision || draft.saveInput) throw conflict()
    const update = change(draft)
    const next = await draftModel.findOneAndUpdate({ ...owned(ownerId, id), version: draft.version }, {
      $set: update, $inc: { revision: 1, version: 1 }
    }, { returnDocument: 'after' }).lean()
    if (next) return next
  }
  throw conflict()
}

export async function editPathOutline(ownerId, id, { revision, title, sourceLanguage, targetLanguage, sourceText, steps, acceptFewer }) {
  return view(await updateDraft(ownerId, id, revision, (draft) => {
    const { outline } = draft
    if (steps.length > draft.input.maxDecks) throw new ApiError(400, 'Lộ trình vượt quá số bộ còn trống.')
    if (acceptFewer && (!outline.exactDecks || steps.length >= outline.exactDecks)) {
      throw new ApiError(400, 'Hãy giữ số bộ đã yêu cầu hoặc chọn số bộ ít hơn.')
    }
    if (new Set(steps.map((step) => step.title.normalize('NFKC').toLowerCase())).size < steps.length) {
      throw new ApiError(400, 'Mỗi bộ cần một tên riêng.')
    }
    const pairChanged = outline.sourceLanguage !== sourceLanguage || outline.targetLanguage !== targetLanguage
    const reference = sourceText ?? draft.input.sourceText
    const sourceChanged = (reference || '') !== (draft.input.sourceText || '')
    const objectives = new Set(steps.map(({ objective }) => objective))
    const gaps = draft.steps.filter(({ objective }) => !objectives.has(objective)).map(({ objective }) => objective)
    return {
      ...(sourceChanged && { input: { ...draft.input, sourceText: reference } }),
      outline: { ...outline, title, sourceLanguage, targetLanguage, exactDecks: acceptFewer ? null : outline.exactDecks,
        gaps: [...new Set([...outline.gaps, ...gaps])].filter((gap) => !objectives.has(gap)).slice(0, 30) },
      steps: steps.map((step) => {
        const previous = draft.steps.find(({ id }) => id === step.id)
        if (reference && (!step.sourceQuote || !reference.includes(step.sourceQuote))) {
          throw new ApiError(400, 'Hãy thêm đoạn trích có trong tài liệu cho bộ thẻ.')
        }
        if (step.exactCards && step.cardCount !== step.exactCards) throw new ApiError(400, 'Số thẻ cố định cần khớp số thẻ dự kiến.')
        if (step.topics.length > step.cardCount) throw new ApiError(400, 'Số thẻ dự kiến cần đủ cho các chủ đề của bộ.')
        if (!pairChanged && !sourceChanged && previous && generationFields(previous) === generationFields(step)) return previous
        return { ...step, status: 'draft', cards: [] }
      })
    }
  }))
}

export async function editPathCards(ownerId, id, stepId, { revision, cards, acceptFewer }) {
  return view(await updateDraft(ownerId, id, revision, (draft) => {
    const step = draft.steps.find(({ id }) => id === stepId)
    if (!step) throw new ApiError(404, 'Không tìm thấy bộ thẻ.')
    if (busy(step)) throw conflict()
    const otherCards = draft.steps.filter(({ id }) => id !== stepId).flatMap(({ cards }) => cards)
    const exactCards = acceptFewer && cards.length < step.exactCards ? null : step.exactCards
    const { cards: valid, missing } = decodeStepCards({ cards }, { ...step, cardCount: 20 }, {
      cards: otherCards, fronts: otherCards.map(({ front }) => front), source: draft.input.sourceText
    })
    if (valid.length !== cards.length) throw new ApiError(400, 'Có thẻ trùng, thiếu nội dung, chủ đề hoặc trích dẫn hợp lệ.')
    const ready = !missing.length && valid.length >= MIN_STEP_CARDS && (!exactCards || valid.length === exactCards)
    return { steps: draft.steps.map((item) => item.id === stepId ? {
      ...step, cards: valid, exactCards, missing, reviewPending: null, status: ready ? 'ready' : 'failed',
      message: ready ? '' : cardIssue({ ...step, exactCards }, valid, missing)
    } : item) }
  }))
}

function cardIssue(step, cards, missing) {
  if (missing.length) return 'Còn thiếu thẻ cho: ' + missing.map((topic) => step.topics[topic - 1]).join(', ')
  if (cards.length < MIN_STEP_CARDS) return 'Cần ít nhất 3 thẻ hợp lệ.'
  return `Có ${cards.length}/${step.exactCards} thẻ đúng yêu cầu.`
}

export async function queuePathSteps(ownerId, id, { revision, stepId }, enqueue) {
  const draft = await updateDraft(ownerId, id, revision, (current) => {
    if (current.outline.exactDecks && current.steps.length !== current.outline.exactDecks) {
      throw new ApiError(400, 'Hãy xác nhận dùng ít bộ hơn hoặc chỉnh dàn ý về đúng số bộ đã yêu cầu.')
    }
    const stale = Date.now() - STALE_JOB_MS
    const steps = current.steps.map((step) => {
      if (stepId ? step.id !== stepId : step.status !== 'draft') return step
      if (busy(step) && step.queuedAt > stale) return step
      return { ...step, status: 'queued', jobId: randomUUID(), queuedAt: Date.now(), message: '' }
    })
    if (steps.every((step, index) => step === current.steps[index])) throw new ApiError(409, 'Chưa có bộ thẻ mới để tạo.')
    return { steps }
  })
  const jobs = draft.steps.filter((step) => step.status === 'queued' && (!stepId || step.id === stepId))
  try {
    await enqueue(jobs.map((step) => ({ ownerId: String(ownerId), draftId: id, stepId: step.id, jobId: step.jobId })))
  } catch {
    await Promise.all(jobs.map((step) => failPathStep({ ownerId, draftId: id, stepId: step.id, jobId: step.jobId },
      'Chưa gửi được bộ thẻ vào hàng đợi. Hãy thử lại.')))
  }
  return readPathDraft(ownerId, id)
}

const jobFilter = ({ ownerId, draftId, stepId, jobId }) => ({
  ...owned(ownerId, draftId), saveInput: { $exists: false },
  steps: { $elemMatch: { id: stepId, jobId, status: { $in: ['queued', 'running'] } } }
})

export function failPathStep(job, message) {
  return draftModel.updateOne(jobFilter(job), { $set: { 'steps.$.status': 'failed', 'steps.$.message': message }, $inc: { version: 1 } })
}

export async function runPathStep(job) {
  const filter = jobFilter(job)
  const draft = await draftModel.findOneAndUpdate(filter, { $set: { 'steps.$.status': 'running', 'steps.$.queuedAt': Date.now() },
    $inc: { version: 1 } }, { returnDocument: 'after' }).lean()
  if (!draft) return
  const step = draft.steps.find(({ id }) => id === job.stepId)
  let generated
  try {
    generated = await writeLearningPathCards(draft, step)
  } catch (error) {
    if (!error.statusCode) throw error
    await failPathStep(job, error.statusCode === 429 ? 'AI đã hết lượt hôm nay. Thử lại khi có lượt mới.' : error.message)
    return
  }
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const current = await draftModel.findOne(filter).lean()
    if (!current) return
    const otherCards = current.steps.filter(({ id }) => id !== step.id).flatMap(({ cards }) => cards)
    const { cards, missing } = decodeStepCards(generated, step, {
      cards: otherCards, fronts: otherCards.map(({ front }) => front), source: current.input.sourceText
    })
    const ready = !generated.reviewError && !missing.length && cards.length >= MIN_STEP_CARDS &&
      (!step.exactCards || cards.length === step.exactCards)
    const fields = ready ? { status: 'ready', cards, previousCards: step.cards, reviewPending: null, missing: [], message: cards.length < step.cardCount
      ? `Đã bao phủ các chủ đề với ${cards.length}/${step.cardCount} thẻ sau khi loại nội dung trùng hoặc thiếu căn cứ.` : '' }
      : { status: 'failed', cards: step.cards.length ? step.cards : cards, missing,
        reviewPending: generated.reviewError ? cards : null,
        message: generated.reviewError || cardIssue(step, cards, missing) }
    const updated = await draftModel.updateOne({ ...filter, version: current.version }, {
      $set: Object.fromEntries(Object.entries(fields).map(([key, value]) => ['steps.$.' + key, value])),
      $inc: { version: 1 }
    })
    if (updated.modifiedCount) return
  }
  await failPathStep(job, 'Bản nháp đang thay đổi. Hãy thử tạo lại bộ này.')
}

export async function savePathDraft(ownerId, id, { revision, requestId, title, description, visibility, steps }) {
  let draft = await findDraft(ownerId, id)
  if (draft.saveInput?.requestId !== undefined && draft.saveInput.requestId !== requestId) throw conflict()
  if (draft.pathId) return { _id: draft.pathId }
  if (!draft.saveInput) {
    if (!title || !steps || requestId !== draft.requestId) throw new ApiError(400, 'Thiếu nội dung cần lưu.')
    draft = await updateDraft(ownerId, id, revision, (current) => {
      const generated = steps.filter(({ stepId }) => stepId)
      if (!generated.length || new Set(generated.map(({ stepId }) => stepId)).size !== generated.length ||
        (current.outline.exactDecks && generated.length !== current.outline.exactDecks)) {
        throw new ApiError(400, 'Số bộ AI được chọn chưa khớp dàn ý đã duyệt.')
      }
      return { saveInput: { requestId, title, description, visibility, steps: steps.map(({ deckId, stepId }) => {
        if (deckId) return { deckId }
        const step = current.steps.find(({ id }) => id === stepId)
        if (step?.status !== 'ready') throw new ApiError(400, 'Hãy duyệt các bộ thẻ trước khi lưu.')
        return { title: step.title, description: step.objective, cards: step.cards.map(({ front, back }) => ({ front, back })) }
      }) } }
    }).catch(async (error) => {
      const current = await findDraft(ownerId, id)
      if (current.saveInput?.requestId === requestId) return current
      throw error
    })
  }
  try {
    const path = await saveGeneratedPath(ownerId, draft.saveInput)
    await draftModel.updateOne(owned(ownerId, id), { $set: { pathId: path._id } })
    return path
  } catch (error) {
    if ([400, 403, 404, 409].includes(error.statusCode)) {
      await draftModel.updateOne({ ...owned(ownerId, id), 'saveInput.requestId': requestId }, {
        $unset: { saveInput: '' }, $inc: { revision: 1, version: 1 }
      })
    }
    throw error
  }
}

export async function discardPathDraft(ownerId, id) {
  const result = await draftModel.deleteOne({ ...owned(ownerId, id), saveInput: { $exists: false } })
  if (!result.deletedCount) throw conflict()
}
