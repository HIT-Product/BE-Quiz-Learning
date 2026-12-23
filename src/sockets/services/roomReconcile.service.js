import { ROOM_LIMITS, ROOM_STATUS } from '../../constants/index.js'
import { studyRoomModel, roomParticipantModel } from '../../models/index.js'
import { logger } from '../../utils/index.js'
import roomAdmission from '../../services/client/roomAdmission.service.js'
import { withRoomMutation } from '../utils/roomMutationLock.js'
import { notifyDirectory } from '../utils/roomEvents.js'
import { transferHostIfNeeded } from './roomGovernance.service.js'
import roomSessionService from './roomSession.service.js'

export const hasReservation = (roomId) => roomParticipantModel.exists({
  roomId, leftAt: null, bannedAt: null, kickedAt: null, joinExpiresAt: { $gt: new Date() }
})

async function reconcile(nsp, room, hooks, stats) {
  const roomId = String(room._id)
  const sockets = await nsp.in(`room:${roomId}`).fetchSockets()
  const connected = new Set(sockets.map(socket => String(socket.data.userId)))
  const leases = await roomSessionService.listPresenceEntries(roomId)
  const now = Date.now()
  const participants = await roomParticipantModel.find({ roomId, leftAt: null, joinExpiresAt: null })
  for (const participant of participants) {
    const userId = String(participant.userId)
    const lease = leases.find(item => String(item.userId) === userId)
    if (connected.has(userId) || participant.disconnectDeadline > new Date(now) ||
        (!participant.disconnectDeadline && lease && now - Number(lease.lastSeen) < ROOM_LIMITS.PRESENCE_STALE_SECONDS * 1000)) continue
    await hooks.settleStudyTime(roomId, userId)
    await hooks.markParticipantLeft(roomId, userId)
    if (lease) await roomSessionService.releaseIfCurrent({ roomId, userId, socketId: lease.socketId, generation: lease.generation })
    await transferHostIfNeeded(nsp, roomId, userId)
    nsp.to(`room:${roomId}`).emit('room:member-left', { userId })
    notifyDirectory(room)
  }
  const remaining = await roomParticipantModel.exists({ roomId, leftAt: null, joinExpiresAt: null })
  if (connected.size || remaining) return false
  // Entries left by an interrupted leave must not permanently block cleanup.
  for (const lease of await roomSessionService.listPresenceEntries(roomId)) {
    if (now - Number(lease.lastSeen) >= ROOM_LIMITS.PRESENCE_STALE_SECONDS * 1000) {
      await roomSessionService.releaseIfCurrent({ roomId, userId: lease.userId, socketId: lease.socketId, generation: lease.generation })
    }
  }
  if (!room.emptySince) {
    await hooks.markRoomBecameEmpty(roomId)
    stats.recovered += 1
    return false
  }
  return now - room.emptySince.getTime() >= ROOM_LIMITS.EMPTY_CLOSE_MINUTES * 60000 && !(await hasReservation(roomId))
}

export async function reconcileRooms(nsp, hooks) {
  const stats = { scanned: 0, closed: 0, recovered: 0, skipped: 0, failed: 0 }
  await withRoomMutation(() => roomAdmission.expireRequests())
  const rooms = studyRoomModel.find({ status: { $in: [ROOM_STATUS.OPEN, ROOM_STATUS.CLOSING] } }).select('_id').lean().cursor()
  for await (const { _id } of rooms) {
    const roomId = String(_id)
    stats.scanned += 1
    try {
      const ready = await withRoomMutation(async () => {
        const room = await studyRoomModel.findById(roomId)
        if (room?.status === ROOM_STATUS.CLOSING) return true
        return room?.status === ROOM_STATUS.OPEN && reconcile(nsp, room, hooks, stats)
      })
      if (ready && await hooks.closeRoom(nsp, roomId, null)) stats.closed += 1
      else stats.skipped += 1
    } catch (error) {
      stats.failed += 1
      logger.error(`Room maintenance failed: roomId=${roomId} error=${error.message}`)
    }
  }
  return stats
}
