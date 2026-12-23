import mongoose from 'mongoose'
import { recordCardReview } from './cardReview.service.js'
import { StatusCodes } from 'http-status-codes'

import { DECK_VISIBILITY, QUESTION_LIMITS, QUESTION_TYPE } from '../../constants/index.js'
import { deckModel, flashcardModel, quizAttemptModel, userModel } from '../../models/index.js'
import { ApiError } from '../../utils/index.js'
import { shuffle, matchAnswer } from '../../utils/quiz.js'
import { buildMultipleChoice, buildTrueFalse, buildWritten } from './question.service.js'
import { STUDY_ACTIVITY_SOURCE, recordStudyActivity } from './studyActivity.service.js'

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
      type: q.type,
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
const submit = async (deckId, userId, { attemptId, answers }) => {
  await getAccessibleDeck(deckId, userId)

  const attemptFilter = { _id: attemptId, userId, deckId }
  const selectedMap = new Map(answers.map((answer) => [answer.questionId, answer.selectedAnswer]))
  let attempt = await quizAttemptModel.findOne(attemptFilter).select('+gradingAt')
  if (!attempt) throw new ApiError(StatusCodes.NOT_FOUND, 'Không tìm thấy lượt làm bài.')

  if (!attempt.submittedAt && !attempt.gradingAt) {
    const gradedAnswers = attempt.answers.map((answer) => {
      const selectedAnswer = selectedMap.get(answer._id.toString()) ?? null
      return {
        ...answer.toObject(),
        selectedAnswer,
        isCorrect: matchAnswer(selectedAnswer || '', answer.correctAnswer)
      }
    })
    const correctCount = gradedAnswers.filter((answer) => answer.isCorrect).length
    const score = Math.round((correctCount / attempt.totalQuestions) * QUESTION_LIMITS.SCORE_PERCENT_MAX)
    const graded = await quizAttemptModel
      .findOneAndUpdate(
        { ...attemptFilter, submittedAt: null, gradingAt: null },
        { $set: { answers: gradedAnswers, correctCount, score, gradingAt: new Date() } },
        { returnDocument: 'after' }
      )
      .select('+gradingAt')
    attempt = graded ?? (await quizAttemptModel.findOne(attemptFilter).select('+gradingAt'))
  }

  if (
    !attempt ||
    !attempt.answers.every((answer) => answer.selectedAnswer === (selectedMap.get(answer._id.toString()) ?? null))
  ) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Không tìm thấy lượt làm bài hoặc bài đã được nộp.')
  }
  if (!attempt.submittedAt) {
    await Promise.all(attempt.answers.map((answer) =>
      recordCardReview(userId, answer.flashcardId, answer.isCorrect, attempt.gradingAt, undefined, attempt._id)
    ))
    await recordStudyActivity(userId, STUDY_ACTIVITY_SOURCE.QUIZ, attempt.gradingAt)
    const submitted = await quizAttemptModel.findOneAndUpdate(
      { ...attemptFilter, submittedAt: null },
      { $set: { submittedAt: attempt.gradingAt } },
      { returnDocument: 'after' }
    )
    if (submitted) return submitted
  }
  return quizAttemptModel.findOne(attemptFilter)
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
