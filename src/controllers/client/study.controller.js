import { StatusCodes } from 'http-status-codes'

import { studyService } from '../../services/client/index.js'
import { catchAsync, response } from '../../utils/index.js'

// [GET] /decks/:deckId/study
const startSession = catchAsync(async (req, res) => {
  const data = await studyService.startSession(req.params.deckId, req.studyPeek ? null : req.user._id, req.validatedQuery.filter)
  res.status(StatusCodes.OK).json(response(StatusCodes.OK, 'Bắt đầu phiên học thành công.', data))
})

// [POST] /decks/:deckId/study/cards/:cardId/review
const reviewCard = catchAsync(async (req, res) => {
  const progress = await studyService.reviewCard(
    req.params.deckId,
    req.params.cardId,
    req.user._id,
    req.body.remembered,
    req.body.lastReviewedAt
  )
  res.status(StatusCodes.OK).json(response(StatusCodes.OK, 'Cập nhật tiến độ thành công.', progress))
})

const getStudyDeck = catchAsync(async (req, res) => {
  const deck = await studyService.getStudyDeck(req.params.deckId, req.user._id, req.studyPeek)
  res.json(response(StatusCodes.OK, 'Đã tải thông tin bộ thẻ.', deck))
})

const setStar = catchAsync(async (req, res) => {
  const data = await studyService.setStar(req.params.deckId, req.params.cardId, req.user._id, req.body.starred)
  res.json(response(StatusCodes.OK, 'Đã cập nhật đánh dấu.', data))
})

export default { startSession, reviewCard, getStudyDeck, setStar }
