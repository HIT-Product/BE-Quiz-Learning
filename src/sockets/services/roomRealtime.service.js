import { withRoomMutation } from '../utils/roomMutationLock.js'
import { notifyDirectory } from '../utils/roomEvents.js'
import { assertRoomAuthority } from '../utils/roomRoles.js'
import { transferHostIfNeeded } from './roomGovernance.service.js'
import { reconcileRooms, hasReservation } from './roomReconcile.service.js'
import roomAdmission from '../../services/client/roomAdmission.service.js'
import roomQuizModel from '../../models/roomQuiz.model.js'
import roomSessionService from './roomSession.service.js'
import { redisClient } from '../../configs/redis.config.js'
import { randomUUID } from 'node:crypto'
import { StatusCodes } from 'http-status-codes'
import { pomodoroQueue } from '../../queues/index.js'
import { ApiError, logger } from '../../utils/index.js'
import { socketError } from '../utils/socketHandler.js'
import { studyRoomModel, roomParticipantModel, roomMessageModel, pomodoroSessionModel } from '../../models/index.js'
import { roomMediaService } from '../../services/client/index.js'
import { STUDY_ACTIVITY_SOURCE, recordStudyActivity } from '../../services/client/studyActivity.service.js'
import { serializePomodoroState } from '../contracts/pomodoro.contract.js'
import {
  ROOM_REDIS_KEY,
  ROOM_REDIS_TTL_SECONDS,
  POMODORO_PHASE,
  POMODORO_STATUS,
  ROOM_STATUS,
  ROOM_LIMITS,
  ROOM_CLOSE_LOCK_SECONDS
} from '../../constants/index.js'

const SETTLE_STUDY = `
local started = tonumber(redis.call('GET', KEYS[1]))
if not started then return 0 end
local seconds = math.min(tonumber(ARGV[2]), math.max(0, math.floor((tonumber(ARGV[1]) - started) / 1000)))
if seconds > 0 then redis.call('ZINCRBY', KEYS[2], seconds, ARGV[3]) end
redis.call('DEL', KEYS[1])
return seconds
`

const pomodoroJobId = (roomId, cycle, phase) => `pomo-${roomId}-${cycle}-${phase}`

const markParticipantLeft = async (roomId, userId) => {
  await roomParticipantModel.updateOne({ roomId, userId, leftAt: null }, { $set: { leftAt: new Date(), disconnectDeadline: null } })
}

const markRoomBecameEmpty = (roomId) =>
  studyRoomModel.updateOne({ _id: roomId, status: ROOM_STATUS.OPEN, emptySince: null },
    { $set: { emptySince: new Date() } })

const markRoomOccupied = (roomId) =>
  studyRoomModel.updateOne({ _id: roomId, status: ROOM_STATUS.OPEN }, { $set: { emptySince: null } })

const markStudyStartIfWorking = async (roomId, userId) => {
  const pomo = await redisClient.hgetall(ROOM_REDIS_KEY.POMODORO(roomId))
  if (pomo?.status === POMODORO_STATUS.RUNNING && pomo?.phase === POMODORO_PHASE.WORK) {
    await redisClient.set(ROOM_REDIS_KEY.STUDY_MARK(roomId, userId), Date.now(), 'EX', ROOM_REDIS_TTL_SECONDS)
  }
}

const settleStudyTime = async (roomId, userId) => {
  const deltaSec = Number(await redisClient.eval(SETTLE_STUDY, 2,
    ROOM_REDIS_KEY.STUDY_MARK(roomId, userId), ROOM_REDIS_KEY.LEADERBOARD(roomId),
    Date.now(), ROOM_LIMITS.WORK_MAX * 60, String(userId)))
  if (deltaSec > 0) await recordStudyActivity(userId, STUDY_ACTIVITY_SOURCE.STUDY_ROOM)
  return deltaSec
}

const settleAllStudyTime = async (roomId) => {
  const userIds = await roomParticipantModel.distinct('userId', { roomId, leftAt: null, joinExpiresAt: null })
  await Promise.all(userIds.map((uid) => settleStudyTime(roomId, uid)))
}

const TAKE_STUDY_SNAPSHOT = `
local pending = redis.call('GET', KEYS[2])
if pending then return pending end
local entries = redis.call('ZRANGE', KEYS[1], 0, -1, 'WITHSCORES')
if #entries == 0 then return nil end
pending = cjson.encode({id = ARGV[1], entries = entries})
redis.call('SET', KEYS[2], pending)
redis.call('DEL', KEYS[1])
return pending
`

const flushLeaderboardToDB = async (roomId) => {
  const pendingKey = ROOM_REDIS_KEY.LEADERBOARD_FLUSH(roomId)
  while (true) {
    const snapshot = await redisClient.eval(TAKE_STUDY_SNAPSHOT, 2, ROOM_REDIS_KEY.LEADERBOARD(roomId), pendingKey, randomUUID())
    if (!snapshot) return
    const { id, entries } = JSON.parse(snapshot)
    const ops = []
    for (let i = 0; i < entries.length; i += 2) {
      ops.push({
        updateOne: {
          filter: { roomId, userId: entries[i], lastStudyFlushId: { $ne: id } },
          update: { $inc: { studySeconds: Number(entries[i + 1]) }, $set: { lastStudyFlushId: id } }
        }
      })
    }
    await roomParticipantModel.bulkWrite(ops)
    await redisClient.del(pendingKey)
  }
}

const buildLeaderboard = async (roomId) => {
  const [redisEntries, persisted, activeUserIds] = await Promise.all([
    redisClient.zrange(ROOM_REDIS_KEY.LEADERBOARD(roomId), 0, -1, 'WITHSCORES'),
    roomParticipantModel.find({ roomId, bannedAt: null }).select('userId studySeconds').lean(),
    roomSessionService.listPresenceUserIds(roomId)
  ])
  const activeStartedAt = activeUserIds.length
    ? await redisClient.mget(activeUserIds.map((userId) => ROOM_REDIS_KEY.STUDY_MARK(roomId, userId)))
    : []

  const totals = new Map()
  for (const participant of persisted) {
    totals.set(String(participant.userId), Number(participant.studySeconds || 0))
  }

  for (let i = 0; i < redisEntries.length; i += 2) {
    const userId = String(redisEntries[i])
    totals.set(userId, (totals.get(userId) || 0) + Number(redisEntries[i + 1]))
  }

  const now = Date.now()
  for (let i = 0; i < activeUserIds.length; i += 1) {
    const startedAt = Number(activeStartedAt[i])
    if (!Number.isFinite(startedAt) || startedAt <= 0) continue
    const activeSeconds = Math.min(Math.max(0, Math.floor((now - startedAt) / 1000)), ROOM_LIMITS.WORK_MAX * 60)
    const userId = String(activeUserIds[i])
    totals.set(userId, (totals.get(userId) || 0) + activeSeconds)
  }

  return [...totals.entries()]
    .map(([userId, studySeconds]) => ({ userId, studySeconds }))
    .sort((a, b) => b.studySeconds - a.studySeconds)
    .slice(0, 50)
}

const buildRoomState = async (roomId, room) => {
  const [pomo, leaderboard, onlineIds, recentMessages] = await Promise.all([
    redisClient.hgetall(ROOM_REDIS_KEY.POMODORO(roomId)),
    buildLeaderboard(roomId),
    roomSessionService.listPresenceUserIds(roomId),
    roomMessageModel
      .find({ roomId, deletedAt: null })
      .populate('senderId', 'displayName avatarUrl')
      .sort({ createdAt: -1 })
      .limit(50)
      .lean()
  ])

  const onlineUsers = onlineIds.length
    ? await roomParticipantModel
        .find({ roomId, userId: { $in: onlineIds }, bannedAt: null })
        .populate('userId', 'displayName avatar avatarUrl')
        .select('userId role')
        .lean()
    : []

  const now = Date.now()
  const pomodoro = serializePomodoroState(pomo, now)

  return {
    room: { ...room.toObject(), roomCode: undefined },
    onlineIds,
    onlineUsers,
    pomodoro,
    leaderboard: room.settings.leaderboardEnabled === false ? [] : leaderboard,
    recentMessages: room.settings.chatEnabled === false ? [] : recentMessages.reverse(),
    serverNow: now
  }
}

const closeError = (statusCode, code, message) => Object.assign(new ApiError(statusCode, message), { code })

const clearRealtimeRoomArtifacts = async (roomId, leases) => {
  const studyMarkKeys = leases.map(({ userId }) => ROOM_REDIS_KEY.STUDY_MARK(roomId, userId))
  const redisKeys = [
    ROOM_REDIS_KEY.PRESENCE(roomId),
    ROOM_REDIS_KEY.POMODORO(roomId),
    ROOM_REDIS_KEY.LEADERBOARD(roomId),
    ...studyMarkKeys
  ]

  await Promise.allSettled(
    leases.flatMap((lease) => [
      roomSessionService.releaseDevice({
        userId: lease.userId,
        socketId: lease.socketId,
        generation: lease.generation
      }),
      roomSessionService.removePresence({
        roomId,
        userId: lease.userId,
        socketId: lease.socketId,
        generation: lease.generation
      })
    ])
  )
  if (redisKeys.length) await redisClient.del(...redisKeys)
}

const closeRoom = async (nsp, roomId, requesterId) => {
  const lockToken = randomUUID()
  const lockKey = ROOM_REDIS_KEY.CLOSE_LOCK(roomId)
  const locked = await redisClient.set(lockKey, lockToken, 'EX', ROOM_CLOSE_LOCK_SECONDS, 'NX')
  if (locked !== 'OK') {
    const room = await studyRoomModel.findById(roomId)
    if (!room) throw closeError(StatusCodes.NOT_FOUND, 'NOT_FOUND', 'Phong hoc khong ton tai.')
    if (requesterId && String(room.hostId) !== String(requesterId)) {
      throw closeError(StatusCodes.FORBIDDEN, 'NOT_HOST', 'Chi chu phong moi duoc dong phong.')
    }
    if (room.status === ROOM_STATUS.CLOSED) return room
    throw closeError(StatusCodes.CONFLICT, 'ROOM_CLOSING', 'Phong hoc dang duoc dong. Vui long thu lai sau.')
  }

  try {
    const existingRoom = await studyRoomModel.findById(roomId)
    if (!existingRoom) throw closeError(StatusCodes.NOT_FOUND, 'NOT_FOUND', 'Phong hoc khong ton tai.')
    if (requesterId && String(existingRoom.hostId) !== String(requesterId)) {
      throw closeError(StatusCodes.FORBIDDEN, 'NOT_HOST', 'Chi chu phong moi duoc dong phong.')
    }
    if (existingRoom.status === ROOM_STATUS.CLOSED) return existingRoom

    const room = await withRoomMutation(async () => {
      const latest = await studyRoomModel.findById(roomId)
      if (!latest || latest.status === ROOM_STATUS.CLOSED) return null
      if (requesterId && String(latest.hostId) !== String(requesterId)) throw closeError(403, 'NOT_HOST', 'Chỉ chủ phòng được kết thúc phòng.')
      if (!requesterId && latest.status === ROOM_STATUS.OPEN) {
        if (!latest.emptySince || Date.now() - latest.emptySince.getTime() < ROOM_LIMITS.EMPTY_CLOSE_MINUTES * 60000 ||
          await hasReservation(roomId) || await roomSessionService.countPresence(roomId) ||
          (await nsp.in(`room:${roomId}`).fetchSockets()).length) return null
      }
      return studyRoomModel.findOneAndUpdate(
        { _id: roomId, status: latest.status, hostId: latest.hostId },
        { $set: { status: ROOM_STATUS.CLOSING, closeReason: latest.closeReason || (requesterId ? 'manual' : 'empty') } },
        { returnDocument: 'after' }
      )
    })

    if (!room && !requesterId) return null
    if (!room) {
      const currentRoom = await studyRoomModel.findById(roomId)
      if (currentRoom?.status === ROOM_STATUS.CLOSED) return currentRoom
      throw closeError(StatusCodes.CONFLICT, 'ROOM_CLOSING', 'Phong hoc dang duoc dong. Vui long thu lai sau.')
    }

    const pomo = await redisClient.hgetall(ROOM_REDIS_KEY.POMODORO(roomId))
    if (pomo?.cycle && pomo?.phase) {
      const job = await pomodoroQueue.getJob(pomodoroJobId(roomId, pomo.cycle, pomo.phase))
      if (job) await job.remove()
    }

    await settleAllStudyTime(roomId)
    await flushLeaderboardToDB(roomId)
    await pomodoroSessionModel.updateMany({ roomId, endedAt: null }, { $set: { endedAt: new Date() } })
    const closedAt = new Date()
    await roomQuizModel.updateMany({ roomId, endedAt: null }, { $set: { endedAt: closedAt } })
    await withRoomMutation(() => roomAdmission.closeRequests(room))
    await roomParticipantModel.updateMany({ roomId, leftAt: null }, { $set: { leftAt: closedAt, joinExpiresAt: null } })
    const leases = await roomSessionService.listPresenceEntries(roomId)
    try {
      await Promise.all(leases.map((lease) => roomMediaService.removeParticipantForHandoff(roomId, lease.userId, { ...lease, roomId })))
      await roomMediaService.deleteRoom(roomId)
    } catch (error) {
      // Media cleanup is best-effort. A LiveKit outage must not prevent the
      // persisted room lifecycle from reaching CLOSED.
      logger.warn(`LiveKit room cleanup failed during close: room=${roomId} error=${error.message}`)
    }

    const closedRoom = await studyRoomModel.findByIdAndUpdate(
      roomId,
      { $set: { status: ROOM_STATUS.CLOSED, closedAt, emptySince: null, deputyId: null, hostOfflineUntil: null }, $unset: { ownerSlot: 1 } },
      { new: true }
    )

    nsp.to(`room:${roomId}`).emit('room:closed', { roomId })
    nsp.in(`room:${roomId}`).socketsLeave(`room:${roomId}`)

    notifyDirectory(closedRoom)
    await clearRealtimeRoomArtifacts(roomId, leases)
    return closedRoom
  } finally {
    const unlockLua = `
      if redis.call('GET', KEYS[1]) == ARGV[1] then
        return redis.call('DEL', KEYS[1])
      end
      return 0
    `
    await redisClient.eval(unlockLua, 1, lockKey, lockToken)
  }
}

const closeIdleRooms = (nsp) => reconcileRooms(nsp, { closeRoom, markRoomBecameEmpty, markParticipantLeft, settleStudyTime })

const assertRoomHost = async (roomId, userId, hostOnly = false) => {
  const room = await studyRoomModel.findById(roomId)
  assertRoomAuthority(room, userId, hostOnly)
  return room
}

const muteAll = async (nsp, roomId, hostId) => {
  const room = await assertRoomHost(roomId, hostId)
  await roomMediaService.muteAllMicrophones(roomId, room.hostId)
  const payload = { roomId, by: String(hostId), exemptUserId: String(room.hostId), at: Date.now() }
  nsp.to(`room:${roomId}`).emit('room:mute-all', payload)
  return { ...payload, micLocked: Boolean(room.settings?.micLocked) }
}

const setMicLock = async (nsp, roomId, hostId, micLocked) => {
  await assertRoomHost(roomId, hostId, true)
  const room = await studyRoomModel.findOneAndUpdate(
    { _id: roomId, status: ROOM_STATUS.OPEN },
    { $set: { 'settings.micLocked': Boolean(micLocked) } },
    { new: true }
  )
  if (!room) throw socketError('NOT_FOUND', 'Phong hoc khong ton tai hoac da dong.')

  const onlineIds = await roomSessionService.listPresenceUserIds(roomId)
  await Promise.allSettled(
    onlineIds
      .filter((userId) => String(userId) !== String(hostId))
      .map((userId) =>
        roomMediaService.updateMicrophonePermission({
          roomId,
          userId,
          allowMicrophone: !micLocked && room.settings.micAllowed !== false,
          allowCamera: room.settings.cameraAllowed !== false,
          allowScreenShare: room.settings.screenShareAllowed !== false
        })
      )
  )

  if (micLocked) await roomMediaService.muteAllMicrophones(roomId, room.hostId)

  const payload = {
    roomId,
    micLocked: Boolean(room.settings.micLocked),
    by: String(hostId),
    exemptUserId: String(room.hostId),
    at: Date.now()
  }
  nsp.to(`room:${roomId}`).emit('room:mic-lock-changed', payload)
  if (payload.micLocked) nsp.to(`room:${roomId}`).emit('room:mute-all', payload)
  return payload
}

const kick = async (nsp, roomId, hostId, targetUserId, { ban = false } = {}) => {
  const room = await assertRoomHost(roomId, hostId, ban)
  if (String(hostId) === String(targetUserId) || String(room.hostId) === String(targetUserId)) {
    throw socketError('INVALID_PAYLOAD', 'Khong the tu da chinh minh.')
  }

  const participant = await roomParticipantModel.findOne({
    roomId,
    userId: targetUserId,
    leftAt: null,
    bannedAt: null
  })
  if (!participant) throw socketError('NOT_FOUND', 'Thanh vien khong con trong phong.')

  await settleStudyTime(roomId, targetUserId)
  const now = new Date()
  participant.leftAt = now
  participant.kickedAt = now
  if (ban) participant.bannedAt = now
  await participant.save()

  await roomMediaService.removeParticipantForHandoff(roomId, targetUserId)

  const active = await roomSessionService.getActiveDevice(targetUserId)
  if (active && String(active.roomId) === String(roomId)) {
    await roomSessionService.releaseDevice({
      userId: targetUserId,
      socketId: active.socketId,
      generation: active.generation
    })
    await roomSessionService.removePresence({
      roomId,
      userId: targetUserId,
      socketId: active.socketId,
      generation: active.generation
    })
    nsp.to(active.socketId).emit(ban ? 'room:banned' : 'room:kicked', { roomId })
    nsp.in(active.socketId).socketsLeave(`room:${roomId}`)
  }

  await transferHostIfNeeded(nsp, roomId, targetUserId)
  notifyDirectory(room)
  nsp.to(`room:${roomId}`).emit('room:member-left', { userId: String(targetUserId) })
  return { roomId, targetUserId: String(targetUserId), banned: ban, hostId: String(room.hostId) }
}

export default {
  markParticipantLeft,
  markRoomBecameEmpty,
  markRoomOccupied,
  markStudyStartIfWorking,
  settleStudyTime,
  settleAllStudyTime,
  flushLeaderboardToDB,
  buildLeaderboard,
  buildRoomState,
  transferHostIfNeeded,
  closeRoom,
  closeIdleRooms,
  muteAll,
  setMicLock,
  kick
}
