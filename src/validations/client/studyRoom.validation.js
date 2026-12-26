import Joi from 'joi'

import { ROOM_LIMITS, ROOM_VISIBILITY } from '../../constants/index.js'

const objectId = Joi.string().hex().length(24)

const create = {
  body: Joi.object({
    title: Joi.string().trim().min(1).max(ROOM_LIMITS.TITLE_MAX).required(),
    visibility: Joi.string()
      .valid(...Object.values(ROOM_VISIBILITY))
      .default(ROOM_VISIBILITY.PRIVATE),
    pomodoroWorkMin: Joi.number().integer().min(ROOM_LIMITS.WORK_MIN).max(ROOM_LIMITS.WORK_MAX).default(25),
    pomodoroBreakMin: Joi.number().integer().min(ROOM_LIMITS.BREAK_MIN).max(ROOM_LIMITS.BREAK_MAX).default(5),
    maxParticipants: Joi.number()
      .integer()
      .min(ROOM_LIMITS.MIN_PARTICIPANTS)
      .max(ROOM_LIMITS.MAX_PARTICIPANTS_HARD)
      .default(ROOM_LIMITS.MAX_PARTICIPANTS_DEFAULT),
    settings: Joi.object({
      requireApproval: Joi.boolean().default(true),
      chatEnabled: Joi.boolean(),
      leaderboardEnabled: Joi.boolean(),
      cameraAllowed: Joi.boolean(),
      micAllowed: Joi.boolean(),
      screenShareAllowed: Joi.boolean(),
      micLocked: Joi.boolean()
    }).default({ requireApproval: true })
  })
}

const list = {
  query: Joi.object({
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(50).default(20),
    keyword: Joi.string().trim().max(100).allow('')
  })
}

const joinByCode = {
  body: Joi.object({
    roomCode: Joi.string().trim().uppercase().alphanum().length(ROOM_LIMITS.ROOM_CODE_LENGTH),
    roomId: objectId
  }).xor('roomCode', 'roomId')
}

const roomIdParam = {
  params: Joi.object({ id: objectId.required() })
}

const cancelReservation = {
  ...roomIdParam,
  body: Joi.object({ reservationExpiresAt: Joi.date().iso().required() })
}

const listMessages = {
  params: Joi.object({ id: objectId.required() }),
  query: Joi.object({
    before: Joi.date().iso(),
    limit: Joi.number().integer().min(1).max(ROOM_LIMITS.MESSAGE_PAGE_SIZE).default(ROOM_LIMITS.MESSAGE_PAGE_SIZE)
  })
}

export default { create, list, joinByCode, roomIdParam, cancelReservation, listMessages }
