import Joi from 'joi'

import { ROOM_LIMITS } from '../../constants/index.js'
import { userModel, studyRoomModel, roomParticipantModel } from '../../models/index.js'
import { roomMediaService, studyRoomService } from '../../services/client/index.js'
import { logger } from '../../utils/index.js'
import { roomRealtimeService, roomSessionService } from '../services/index.js'
import { withRoomMutation } from '../utils/roomMutationLock.js'
import { assertCurrentRoomSession } from '../utils/roomSessionGuard.js'
import { changeRoles, emitRoles } from '../services/roomGovernance.service.js'
import { assertRoomAuthority } from '../utils/roomRoles.js'
import { notifyDirectory } from '../utils/roomEvents.js'
import { safeHandler, socketError } from '../utils/socketHandler.js'

const roomIdSchema = Joi.object({
  roomId: Joi.string().hex().length(24).required()
})

const targetSchema = Joi.object({
  roomId: Joi.string().hex().length(24).required(),
  targetUserId: Joi.string().hex().length(24).required()
})

const micLockSchema = Joi.object({
  roomId: Joi.string().hex().length(24).required(),
  micLocked: Joi.boolean().required()
})

const validate = (schema, payload) => {
  const { value, error } = schema.validate(payload, { abortEarly: false, stripUnknown: true })
  if (error) throw socketError('INVALID_PAYLOAD', 'Du lieu phong hoc khong hop le.')
  return value
}

const finishLeave = async (nsp, socket, roomId, userId) => {
  const generation = socket.data.generation
  const socketId = socket.id

  // Stop delivering room events immediately. Keep roomId on socket.data until
  // persistent/session cleanup succeeds so disconnect grace can safely retry.
  await socket.leave(`room:${roomId}`)

  const released = await roomSessionService.releaseDevice({ userId, socketId, generation })
  if (!released) {
    const active = await roomSessionService.getActiveDevice(userId)
    if (active) {
      // A newer device generation owns the room. The stale socket may leave
      // locally, but it must never mark the newer participant session as left.
      socket.data.roomId = null
      return { roomId: String(roomId), left: false, stale: true }
    }
  }

  await roomRealtimeService.settleStudyTime(roomId, userId)
  await roomRealtimeService.markParticipantLeft(roomId, userId)

  const onlineCount = await roomSessionService.removePresence({
    roomId,
    userId,
    socketId,
    generation
  })

  nsp.to(`room:${roomId}`).emit('room:member-left', { userId: String(userId) })
  await roomRealtimeService.transferHostIfNeeded(nsp, roomId, userId)
  if (onlineCount === 0) await roomRealtimeService.markRoomBecameEmpty(roomId)
  notifyDirectory(await studyRoomModel.findById(roomId).select('visibility'))
  await roomMediaService.removeParticipantForHandoff(roomId, userId)

  socket.data.roomId = null
  socket.data.generation = null
  return { roomId: String(roomId), left: true, stale: false }
}

const assertClaimAccepted = (claim) => {
  if (claim.status === 'OK') return

  const failures = {
    ACTIVE_OTHER_ROOM: ['ACTIVE_ROOM_CONFLICT', 'Bạn đang hoạt động trong một phòng học khác.'],
    SWITCH_REQUIRED: [
      'SWITCH_REQUIRED',
      'Phòng học này đang mở trên thiết bị khác. Hãy rời phiên cũ trước khi thử lại.'
    ],
    STALE_SWITCH: ['STALE_SWITCH', 'Yêu cầu chuyển thiết bị đã hết hạn. Vui lòng thử lại.'],
    ROOM_FULL: ['ROOM_FULL', 'Phòng học đã đủ thành viên.']
  }
  const [code, message] = failures[claim.status] || [
    'INTERNAL_ERROR',
    'Không thể giữ phiên phòng học. Vui lòng thử lại.'
  ]
  throw socketError(code, message)
}

const roleSchema = targetSchema.keys({
  targetUserId: Joi.string().hex().length(24).allow(null).required(),
  action: Joi.string().valid('deputy', 'transfer').required()
}).custom((value, helpers) => value.action === 'transfer' && !value.targetUserId ? helpers.error('any.invalid') : value)

const registerRoomHandlers = (nsp, socket) => {
  const userId = socket.user._id
  const mutate = (event, handler) => socket.on(event, safeHandler((payload) => withRoomMutation(() => handler(payload))))
  mutate('room:manage-role', async (payload) => {
    const { roomId, targetUserId, action } = validate(roleSchema, payload)
    const room = await assertCurrentRoomSession(socket, roomId)
    await changeRoles(nsp, room, userId, targetUserId, action)
  })

  mutate(
    'room:join',
    async (payload) => {
      const { roomId } = validate(roomIdSchema, payload)
      if (!socket.connected) throw socketError('UNAUTHORIZED', 'Phiên đã ngắt kết nối.')
      const room = await studyRoomService.findOpenRoom(roomId).catch(error => {
        if (error.statusCode !== 404) throw error
        throw socketError('ROOM_CLOSED', 'Phòng học đã kết thúc.')
      })
      let participant
      try {
        participant = await studyRoomService.assertActiveParticipant(roomId, userId)
      } catch (error) {
        if (error.statusCode !== 404) throw error
        throw socketError('ROOM_ENTRY_REQUIRED', 'Lượt vào phòng đã hết hạn. Hãy tham gia lại từ danh sách.')
      }
      const profile = await userModel.findById(userId).select('displayName avatar avatarUrl').lean()

      const claim = await roomSessionService.claimJoin({
        roomId,
        userId,
        socketId: socket.id,
        sessionId: socket.user.sessionId,
        deviceId: socket.data.deviceId,
        maxParticipants: room.maxParticipants
      })
      assertClaimAccepted(claim)

      socket.data.generation = claim.generation
      const previous = claim.previousActive
      const tookOver = Boolean(previous?.socketId && previous.socketId !== socket.id)

      try {
        if (!socket.connected) throw socketError('UNAUTHORIZED', 'Phiên đã ngắt kết nối.')
        await socket.join(`room:${roomId}`)
        socket.data.roomId = roomId
        socket.data.chatEnabled = room.settings.chatEnabled
        socket.data.profile = profile
        await roomRealtimeService.markRoomOccupied(roomId)
        if (!claim.previousPresenceRaw) await roomRealtimeService.markStudyStartIfWorking(roomId, userId)

        if (String(room.hostId) === String(userId) && room.hostOfflineUntil) {
          room.hostOfflineUntil = null
          await room.save()
          emitRoles(nsp, room)
        }
        const snapshot = {
          ...(await roomRealtimeService.buildRoomState(roomId, room)),
          deviceGeneration: claim.generation,
          tookOver
        }

        await studyRoomService.activateParticipant(roomId, userId)
        snapshot.room.approvedEntry = Boolean(participant.admissionRequestId)
        if (String(room.hostId) === String(userId)) snapshot.room.roomCode = room.roomCode
        notifyDirectory(room)

        if (tookOver) {
          nsp.to(previous.socketId).emit('room:session-taken-over', {
            roomId: String(roomId),
            newDeviceId: socket.data.deviceId,
            generation: claim.generation,
            message: 'Phòng học đã được chuyển sang phiên mới.'
          })
          nsp.in(previous.socketId).socketsLeave(`room:${roomId}`)
          await roomMediaService.removeParticipantForHandoff(roomId, userId, previous)
        }

        if (!claim.previousPresenceRaw) {
          socket.to(`room:${roomId}`).emit('room:member-joined', { userId: String(userId), profile, role: participant.role })
        }
        return snapshot
      } catch (error) {
        socket.leave(`room:${roomId}`)
        socket.data.roomId = null
        socket.data.generation = null
        await Promise.allSettled([
          roomSessionService.rollbackClaim({
            roomId,
            userId,
            socketId: socket.id,
            generation: claim.generation,
            previousActiveRaw: claim.previousActiveRaw,
            previousPresenceRaw: claim.previousPresenceRaw
          })
        ])
        try {
          if ((await roomSessionService.countPresence(roomId)) === 0) {
            await roomRealtimeService.markRoomBecameEmpty(roomId)
          }
        } catch (cleanupError) {
          logger.warn(`Join rollback cleanup failed: room=${roomId} user=${userId} error=${cleanupError.message}`)
        }
        throw error
      }
    }
  )

  mutate(
    'room:leave',
    async (payload) => {
      const { roomId } = validate(roomIdSchema, payload)
      if (!socket.data.roomId) {
        return { roomId: String(roomId), left: false, alreadyLeft: true }
      }
      if (String(socket.data.roomId) !== String(roomId)) {
        throw socketError('INVALID_PAYLOAD', 'Socket khong thuoc phong hoc nay.')
      }
      return finishLeave(nsp, socket, roomId, userId)
    }
  )

  socket.on(
    'leaderboard:get',
    safeHandler(async (payload) => {
      const { roomId } = validate(roomIdSchema, payload)
      const room = await assertCurrentRoomSession(socket, roomId)
      if (!room.settings.leaderboardEnabled) throw socketError('FEATURE_DISABLED', 'Bảng xếp hạng đang tắt.')
      return roomRealtimeService.buildLeaderboard(roomId)
    })
  )

  socket.on(
    'room:heartbeat',
    safeHandler(async (payload) => {
      const { roomId } = validate(roomIdSchema, payload)
      await assertCurrentRoomSession(socket, roomId)
      const refreshed = await roomSessionService.heartbeat({
        roomId,
        userId,
        socketId: socket.id,
        deviceId: socket.data.deviceId,
        generation: socket.data.generation
      })
      if (!refreshed) {
        throw socketError('SESSION_TAKEN_OVER', 'Phien phong hoc da khong con hop le. Hay ket noi lai.')
      }
      return { roomId }
    })
  )

  mutate('room:kick', async (payload) => {
      const { roomId, targetUserId } = validate(targetSchema, payload)
      await assertCurrentRoomSession(socket, roomId)
      return roomRealtimeService.kick(nsp, roomId, userId, targetUserId)
  })

  mutate('room:ban', async (payload) => {
      const { roomId, targetUserId } = validate(targetSchema, payload)
      await assertCurrentRoomSession(socket, roomId)
      return roomRealtimeService.kick(nsp, roomId, userId, targetUserId, { ban: true })
  })

  mutate('room:mute-member', async (payload) => {
    const { roomId, targetUserId } = validate(targetSchema, payload)
    const room = await assertCurrentRoomSession(socket, roomId)
    assertRoomAuthority(room, userId)
    if (String(room.hostId) === String(targetUserId)) throw socketError('INVALID_TARGET', 'Không thể tắt micro của chủ phòng.')
    await studyRoomService.assertJoinedParticipant(roomId, targetUserId)
    await roomMediaService.muteMemberMicrophone(roomId, targetUserId)
  })

  mutate('room:mute-all', async (payload) => {
      const { roomId } = validate(roomIdSchema, payload)
      await assertCurrentRoomSession(socket, roomId)
      return roomRealtimeService.muteAll(nsp, roomId, userId)
  })

  mutate('room:set-mic-lock', async (payload) => {
      const { roomId, micLocked } = validate(micLockSchema, payload)
      await assertCurrentRoomSession(socket, roomId)
      return roomRealtimeService.setMicLock(nsp, roomId, userId, micLocked)
  })

  socket.on(
    'room:close',
    safeHandler(async (payload) => {
      const { roomId } = validate(roomIdSchema, payload)
      await assertCurrentRoomSession(socket, roomId)
      return roomRealtimeService.closeRoom(nsp, roomId, userId)
    })
  )

  socket.on('disconnect', (reason) => {
    const roomId = socket.data.roomId
    if (!roomId) return

    const deadline = new Date(Date.now() + ROOM_LIMITS.DISCONNECT_GRACE_MS)
    const generation = socket.data.generation
    void withRoomMutation(async () => {
      const lease = await roomSessionService.getActiveDevice(userId)
      if (lease?.socketId !== socket.id || lease.generation !== generation) return
      await roomParticipantModel.updateOne({ roomId, userId, leftAt: null }, {
        $set: { disconnectDeadline: deadline, disconnectGeneration: generation }
      })
      const room = await studyRoomModel.findOneAndUpdate({ _id: roomId, hostId: userId, status: 'open' },
        { $set: { hostOfflineUntil: deadline } }, { new: true })
      if (room) emitRoles(nsp, room)
    }).catch(error => logger.warn(`Room disconnect could not be recorded: ${error.message}`))

    setTimeout(async () => {
      try {
        await withRoomMutation(() => finishLeave(nsp, socket, roomId, userId))
        logger.info(`Disconnect grace cleanup: room=${roomId} user=${userId} reason=${reason}`)
      } catch (error) {
        logger.error(`Disconnect cleanup failed: room=${roomId} user=${userId} error=${error.message}`)
      }
    }, ROOM_LIMITS.DISCONNECT_GRACE_MS).unref()
  })
}

export default registerRoomHandlers
