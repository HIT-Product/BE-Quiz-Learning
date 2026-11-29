import { StatusCodes } from 'http-status-codes'
import { recordCardReview } from './cardReview.service.js'

import { DECK_VISIBILITY, QUESTION_LIMITS, QUESTION_TYPE } from '../../constants/index.js'
import { deckModel, flashcardModel, quizAttemptModel, userModel } from '../../models/index.js'
import { ApiError } from '../../utils/index.js'
import { shuffle, matchAnswer } from '../../utils/quiz.js'
import { buildMultipleChoice, buildTrueFalse, buildWritten } from './question.service.js'
import { STUDY_ACTIVITY_SOURCE, recordStudyActivity } from './studyActivity.service.js'
import mongoose from 'mongoose'

// Kiểm tra quyền truy cập deck.
const getAccessibleDeck = async (deckId, userId) => {
  const deck = await deckModel.findById(deckId)
  if (!deck) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Không tìm thấy bộ thẻ.')
  }
  const isOwner = deck.ownerId.toString() === userId.toString()
  if (!isOwner && deck.visibility !== DECK_VISIBILITY.PUBLIC) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Không tìm thấy bộ thẻ.')
  }
  return deck
}

const builders = {
  [QUESTION_TYPE.MULTIPLE_CHOICE]: buildMultipleChoice,
  [QUESTION_TYPE.TRUE_FALSE]: buildTrueFalse,
  [QUESTION_TYPE.WRITTEN]: buildWritten
}

// Tạo quiz.
const generate = async (deckId, userId, config) => {
  await getAccessibleDeck(deckId, userId)

  const cards = await flashcardModel.find({ deckId })
  if (cards.length === 0) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Bộ thẻ chưa có thẻ học nào.')
  }

  const types = cards.length === 1
    ? [QUESTION_TYPE.WRITTEN]
    : config.types?.length ? config.types : [QUESTION_TYPE.MULTIPLE_CHOICE]

  const user = await userModel.findById(userId).select('defaultQuizSize')
  const limit = config.limit || user?.defaultQuizSize || QUESTION_LIMITS.DEFAULT_QUIZ_LIMIT

  const selected = shuffle(cards).slice(0, limit)
  const questions = selected.map((card, index) => builders[types[index % types.length]](card, cards))

  const attempt = await quizAttemptModel.create({
    userId,
    deckId,
    totalQuestions: questions.length,
    correctCount: 0,
    score: 0,
    startedAt: new Date(),
    submittedAt: null,
    answers: questions.map((q) => ({
      flashcardId: q.flashcardId,
      questionText: q.questionText,
      correctAnswer: q.correctAnswer,
      selectedAnswer: null,
      isCorrect: false
    }))
  })

  const safeQuestions = questions.map((q, i) => ({
    questionId: attempt.answers[i]._id,
    type: q.type,
    flashcardId: q.flashcardId,
    questionText: q.questionText,
    ...(q.options ? { options: q.options } : {})
  }))

  return { attemptId: attempt._id, startedAt: attempt.startedAt, questions: safeQuestions }
}

// Chấm và nộp quiz.
const submit = async (deckId, userId, payload) => {
  await getAccessibleDeck(deckId, userId)

  const { attemptId, answers } = payload

  const selector = { _id: attemptId, userId, deckId }
  const attempt = await quizAttemptModel.findOne(selector)
  if (!attempt) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Không tìm thấy lượt làm bài hoặc bài đã được nộp.')
  }
  let saved = attempt
  if (!attempt.submittedAt) {
    const selectedMap = new Map(answers.map((a) => [a.questionId, a.selectedAnswer]))

    let correctCount = 0
    for (const ans of attempt.answers) {
      const selected = selectedMap.get(ans._id.toString()) ?? null
      ans.selectedAnswer = selected
      ans.isCorrect = matchAnswer(selected || '', ans.correctAnswer)
      if (ans.isCorrect) correctCount++
    }

    attempt.correctCount = correctCount
    attempt.score = Math.round((correctCount / attempt.totalQuestions) * QUESTION_LIMITS.SCORE_PERCENT_MAX)
    attempt.submittedAt = new Date()
    saved = await quizAttemptModel.findOneAndUpdate(
      { ...selector, submittedAt: null },
      { $set: {
        answers: attempt.answers,
        correctCount: attempt.correctCount,
        score: attempt.score,
        submittedAt: attempt.submittedAt
      } },
      { new: true }
    )
    if (!saved) saved = await quizAttemptModel.findOne(selector)
  }
  if (!saved) throw new ApiError(StatusCodes.NOT_FOUND, 'Không tìm thấy lượt làm bài.')
  await Promise.all(saved.answers.map((answer) =>
    recordCardReview(userId, answer.flashcardId, answer.isCorrect, saved.submittedAt)
  ))
  await recordStudyActivity(userId, STUDY_ACTIVITY_SOURCE.QUIZ, saved.submittedAt)
  return saved
}

const getAttempt = async (deckId, userId, attemptId, submitted) => {
  if (!mongoose.isObjectIdOrHexString(deckId) || !mongoose.isObjectIdOrHexString(attemptId)) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Không tìm thấy kết quả bài kiểm tra.')
  }
  await getAccessibleDeck(deckId, userId)
  const query = quizAttemptModel.findOne({
    _id: attemptId, userId, deckId, submittedAt: submitted ? { $ne: null } : null
  })
  const result = await (submitted ? query : query.select('_id'))
  if (!result) throw new ApiError(StatusCodes.NOT_FOUND, 'Không tìm thấy kết quả bài kiểm tra.')
  return result
}

export default { generate, submit, getAttempt }
