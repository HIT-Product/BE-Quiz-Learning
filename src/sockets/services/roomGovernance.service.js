import { studyRoomModel, roomParticipantModel } from '../../models/index.js'
import { ROOM_STATUS } from '../../constants/index.js'
import { logger } from '../../utils/index.js'
import studyRoomService from '../../services/client/studyRoom.service.js'
import roomAdmission from '../../services/client/roomAdmission.service.js'
import { assertRoomAuthority, successionOrder } from '../utils/roomRoles.js'
import { notifyDirectory } from '../utils/roomEvents.js'
import { socketError } from '../utils/socketHandler.js'

export function emitRoles(nsp, room) {
  nsp.to(`room:${room._id}`).emit('room:roles-updated', {
    roomId: String(room._id), hostId: String(room.hostId), deputyId: room.deputyId ? String(room.deputyId) : null,
    hostOfflineUntil: room.hostOfflineUntil
  })
  roomAdmission.queueEvent(room)
}

function ownsDifferentRoom(room, userId) {
  return studyRoomModel.exists({ _id: { $ne: room._id }, hostId: userId,
    status: { $in: [ROOM_STATUS.OPEN, ROOM_STATUS.CLOSING] } })
}

export async function transferHostIfNeeded(nsp, roomId, leftUserId) {
  const room = await studyRoomModel.findOne({ _id: roomId, status: ROOM_STATUS.OPEN })
  if (!room) return
  if (String(room.deputyId) === String(leftUserId)) room.deputyId = null
  if (String(room.hostId) === String(leftUserId)) {
    const sockets = await nsp.in(`room:${roomId}`).fetchSockets()
    const onlineIds = sockets.map(socket => socket.data.userId)
    const candidates = await roomParticipantModel.find({
      roomId, userId: { $in: onlineIds }, leftAt: null, kickedAt: null, bannedAt: null,
      joinExpiresAt: null, disconnectDeadline: null
    }).lean()
    for (const candidate of successionOrder(room, candidates)) {
      if (await ownsDifferentRoom(room, candidate.userId)) continue
      room.hostId = candidate.userId
      room.ownerSlot = candidate.userId
      if (String(room.deputyId) === String(candidate.userId)) room.deputyId = null
      break
    }
    room.hostOfflineUntil = null
  }
  if (!room.isModified()) return
  await room.save()
  emitRoles(nsp, room)
  notifyDirectory(room)
}

export async function changeRoles(nsp, room, actorId, targetId, action) {
  assertRoomAuthority(room, actorId, true)
  if (targetId && String(targetId) === String(actorId)) {
    throw socketError('INVALID_TARGET', 'Hãy chọn thành viên khác.')
  }
  if (targetId) await studyRoomService.assertJoinedParticipant(room._id, targetId)
  if (action === 'transfer') {
    if (await ownsDifferentRoom(room, targetId)) {
      throw socketError('ACTIVE_ROOM_EXISTS', 'Thành viên đã điều hành một phòng khác.')
    }
    room.hostId = targetId
    room.ownerSlot = targetId
    if (String(room.deputyId) === String(targetId)) room.deputyId = null
  } else {
    room.deputyId = targetId || null
  }
  await room.save()
  emitRoles(nsp, room)
  notifyDirectory(room)
  logger.info(`Study room role updated: room=${room._id} actor=${actorId} action=${action} target=${targetId || 'none'}`)
}
