import { studyRoomModel, roomParticipantModel, userModel } from '../../models/index.js'
import roomJoinRequestModel, { REQUEST_STATUS as S } from '../../models/roomJoinRequest.model.js'
import { ROOM_LIMITS, ROOM_STATUS } from '../../constants/index.js'
import { ApiError, logger } from '../../utils/index.js'
import { withRoomMutation } from '../../sockets/utils/roomMutationLock.js'
import { notifyIdentity } from '../../sockets/utils/roomEvents.js'
import studyRoomService from './studyRoom.service.js'

const requestDuration = 5 * 60 * 1000
const decisionRetention = 24 * 60 * 60 * 1000
const ownStatus = (status, code, message) => Object.assign(new ApiError(status, message), { code })
const available = () => ownStatus(404, 'ROOM_NOT_FOUND', 'Phòng không tồn tại hoặc đã đóng.')
const queueEvent = (room) => {
  const payload = { roomId: String(room._id) }
  notifyIdentity(room.hostId, 'room:queue-updated', payload)
  notifyIdentity(room.deputyId, 'room:queue-updated', payload)
}
const publish = (room, userId) => {
  notifyIdentity(userId, 'room:join-request-updated', { roomId: String(room._id) })
  queueEvent(room)
}

function publicRequest(request, room) {
  return { requestId: request._id, status: room.status === ROOM_STATUS.OPEN
    ? request.active && request.expiresAt <= new Date() ? S.EXPIRED : request.status
    : 'closed', expiresAt: request.expiresAt, serverNow: new Date(), room: { _id: room._id, title: room.title, hostId: room.hostId,
      hostOfflineUntil: room.hostOfflineUntil, hasDeputy: Boolean(room.deputyId) } }
}

const findMine = (userId, roomId) => roomJoinRequestModel.findOne({
  userId, ...(roomId ? { roomId } : { active: true, expiresAt: { $gt: new Date() } })
}).sort({ createdAt: -1, _id: -1 })

async function readMine(userId, roomId) {
  const request = await findMine(userId, roomId)
  if (!request) return null
  const room = await studyRoomModel.findById(request.roomId).populate('hostId', 'displayName')
  return room ? publicRequest(request, room) : null
}

async function finishRequest(request, status) {
  const result = await roomJoinRequestModel.findOneAndUpdate({ _id: request._id, status: request.status }, {
    $set: { status, active: false, purgeAt: new Date(Date.now() + decisionRetention) }
  }, { returnDocument: 'after' })
  if (result && request.status === S.APPROVED && status !== S.JOINED) {
    await roomParticipantModel.updateOne({ roomId: request.roomId, userId: request.userId,
      admissionRequestId: request._id, leftAt: null, joinExpiresAt: { $ne: null } },
    { $set: { leftAt: new Date(), joinExpiresAt: null } })
  }
  return result
}

async function expireRequests(filter = {}) {
  const requests = await roomJoinRequestModel.find({ ...filter, active: true, expiresAt: { $lte: new Date() } }).limit(100)
  for (const request of requests) {
    // A successful socket entry can survive a failed request-status write.
    const entered = request.status === S.APPROVED && await roomParticipantModel.exists({
      roomId: request.roomId, userId: request.userId, admissionRequestId: request._id,
      enteredAt: { $type: 'date' }, joinExpiresAt: null
    })
    if (await finishRequest(request, entered ? S.JOINED : S.EXPIRED)) {
      const room = await studyRoomModel.findById(request.roomId)
      if (room) publish(room, request.userId)
    }
  }
}

const assertNoOtherRoom = async (userId, roomId) => {
  if (await roomParticipantModel.exists({ userId, roomId: { $ne: roomId }, leftAt: null,
    $or: [{ joinExpiresAt: null }, { joinExpiresAt: { $gt: new Date() } }] })) {
    throw ownStatus(409, 'ACTIVE_ROOM_CONFLICT', 'Hãy rời phòng hiện tại trước khi vào phòng khác.')
  }
}

const join = (userId, { roomCode, roomId }) => withRoomMutation(async (assertLock) => {
  const room = await studyRoomModel.findOne({
    status: ROOM_STATUS.OPEN,
    ...(roomCode ? { roomCode } : { _id: roomId, $or: [{ visibility: 'public' }, { hostId: userId }] })
  })
  if (!room) throw available()
  if (await roomParticipantModel.exists({ roomId: room._id, userId, bannedAt: { $ne: null } })) throw available()
  await expireRequests({ userId })
  const pending = await findMine(userId)
  if (pending && String(pending.roomId) !== String(room._id)) {
    throw ownStatus(409, 'REQUEST_PENDING', 'Bạn đang chờ duyệt vào phòng khác.')
  }
  if (pending) return { pending: publicRequest(pending, room) }
  await assertNoOtherRoom(userId, room._id)
  const existing = await roomParticipantModel.findOne({
    roomId: room._id, userId, leftAt: null, bannedAt: null, kickedAt: null, joinExpiresAt: null,
    $or: [{ disconnectDeadline: null }, { disconnectDeadline: { $gt: new Date() } }]
  })
  if (existing || String(room.hostId) === String(userId) || !room.settings.requireApproval) {
    await studyRoomService.ensureCapacity(room, userId)
    await assertLock()
    await studyRoomService.reserveParticipant({ roomId: room._id, userId, role: String(room.hostId) === String(userId) ? 'host' : 'member' })
    const payload = room.toObject()
    if (String(room.hostId) !== String(userId)) delete payload.roomCode
    return { room: payload }
  }

  const rejectedRecently = await roomJoinRequestModel.exists({
    roomId: room._id, userId, status: S.REJECTED, updatedAt: { $gt: new Date(Date.now() - 30000) }
  })
  if (rejectedRecently) throw ownStatus(429, 'REQUEST_COOLDOWN', 'Hãy chờ 30 giây rồi gửi lại yêu cầu.')
  if (await roomJoinRequestModel.countDocuments({ roomId: room._id, status: S.PENDING, expiresAt: { $gt: new Date() } }) >= 50) {
    throw ownStatus(409, 'QUEUE_FULL', 'Danh sách chờ đã đầy.')
  }
  await assertLock()
  const request = await roomJoinRequestModel.create({
    roomId: room._id, userId, status: S.PENDING, expiresAt: new Date(Date.now() + requestDuration)
  })
  publish(room, userId)
  return { pending: publicRequest(request, room) }
})

async function assertModerator(roomId, userId, credentials) {
  const { room } = await studyRoomService.assertJoinedParticipant(roomId, userId, credentials)
  if (![room.hostId, room.deputyId].some(id => id && String(id) === String(userId))) {
    throw ownStatus(403, 'NOT_MODERATOR', 'Bạn không có quyền quản lý hàng chờ.')
  }
  return room
}

async function listRequests(roomId, userId, credentials) {
  const room = await assertModerator(roomId, userId, credentials)
  const now = new Date()
  const [requests, occupied] = await Promise.all([
    roomJoinRequestModel.find({ roomId, status: S.PENDING, expiresAt: { $gt: now } })
      .select('userId createdAt expiresAt').sort({ createdAt: 1, _id: 1 }).limit(50)
      .populate('userId', 'displayName avatar avatarUrl').lean(),
    roomParticipantModel.countDocuments({ roomId, leftAt: null, bannedAt: null, kickedAt: null,
      $or: [{ joinExpiresAt: null }, { joinExpiresAt: { $gt: now } }] })
  ])
  return { requests, available: Math.max(0, room.maxParticipants - occupied) }
}

const decide = (roomId, userId, requestId, accept, credentials) => withRoomMutation(async (assertLock) => {
  const room = await assertModerator(roomId, userId, credentials)
  const all = !requestId
  const requests = await roomJoinRequestModel.find({ roomId, status: S.PENDING,
    expiresAt: { $gt: new Date() }, ...(all ? {} : { _id: requestId }) })
    .sort({ createdAt: 1, _id: 1 }).limit(50)
  if (!all && !requests.length) throw ownStatus(409, 'REQUEST_CHANGED', 'Yêu cầu đã được xử lý hoặc đã hết hạn.')
  let processed = 0
  for (const request of requests) {
    await assertLock()
    if (!accept) {
      await finishRequest(request, S.REJECTED)
      await roomJoinRequestModel.updateOne({ _id: request._id }, { $set: { reviewedBy: userId } })
    } else {
      try {
        await studyRoomService.ensureCapacity(room, request.userId)
        await assertNoOtherRoom(request.userId, roomId)
        if (await userModel.exists({ _id: request.userId, bannedAt: { $ne: null } }) ||
          await roomParticipantModel.exists({ roomId, userId: request.userId, bannedAt: { $ne: null } })) {
          await finishRequest(request, S.REJECTED)
          publish(room, request.userId)
          continue
        }
        const expiresAt = new Date(Date.now() + ROOM_LIMITS.JOIN_RESERVATION_SECONDS * 1000)
        await studyRoomService.reserveParticipant({ roomId, userId: request.userId, admissionRequestId: request._id, expiresAt })
        try {
          await roomJoinRequestModel.updateOne({ _id: request._id, status: S.PENDING }, {
            $set: { status: S.APPROVED, expiresAt, reviewedBy: userId }
          })
        } catch (error) {
          await studyRoomService.cancelReservation(roomId, request.userId, expiresAt)
          throw error
        }
      } catch (error) {
        if (all && error.code === 'ROOM_FULL') break
        if (all && (error.code === 'ACTIVE_ROOM_CONFLICT' || error.code === 11000)) continue
        throw error
      }
    }
    processed += 1
    logger.info(`Study room admission: room=${roomId} request=${request._id} actor=${userId} action=${accept ? 'approved' : 'rejected'}`)
    publish(room, request.userId)
  }
  return { processed }
})

const cancel = (roomId, userId) => withRoomMutation(async () => {
  const request = await findMine(userId, roomId)
  if (!request?.active) return
  await finishRequest(request, S.CANCELLED)
  const room = await studyRoomModel.findById(roomId)
  if (room) publish(room, userId)
})

async function closeRequests(room) {
  const requests = await roomJoinRequestModel.find({ roomId: room._id, active: true })
  for (const request of requests) {
    await finishRequest(request, S.CANCELLED)
    publish(room, request.userId)
  }
}

export default { join, readMine, listRequests, decide, cancel, closeRequests, expireRequests, assertModerator, queueEvent }
