import mongoose from 'mongoose'
import { isFlashcardAiRequest } from '../utils/flashcardAiRequest.js'
import { StatusCodes, getReasonPhrase } from 'http-status-codes'

import { logger } from '../utils/index.js'
import { ApiError } from '../utils/index.js'
import { envConfig } from '../configs/index.js'

const errorConverter = (err, req, res, next) => {
  let error = err

  if (!(error instanceof ApiError)) {
    const isMongooseError = error instanceof mongoose.Error

    const statusCode =
      error.statusCode || (isMongooseError ? StatusCodes.BAD_REQUEST : StatusCodes.INTERNAL_SERVER_ERROR)

    const message = error.message || getReasonPhrase(statusCode)

    error = new ApiError(statusCode, message, false, err.stack)
  }

  next(error)
}

const errorHandler = async (err, req, res, next) => {
  let { statusCode, message } = err

  const sensitiveRequest = isFlashcardAiRequest(req)
  if ((sensitiveRequest || envConfig.server.nodeEnv === 'production') && !err.isOperational) {
    statusCode = StatusCodes.INTERNAL_SERVER_ERROR
    message = 'Server xảy ra lỗi, vui lòng thử lại sau.'
  }

  res.locals.errorMessage = err.message

  const response = {
    statusCode,
    message,
    ...(err.isOperational && typeof err.code === 'string' && { code: err.code }),
    ...(envConfig.server.nodeEnv === 'development' && !sensitiveRequest && { stack: err.stack })
  }

  if (envConfig.server.nodeEnv === 'development') {
    logger.error(sensitiveRequest ? 'Flashcard AI request failed with HTTP ' + statusCode : err.stack || err)
  }

  return res.status(statusCode).send(response)
}

export default { errorHandler, errorConverter }
