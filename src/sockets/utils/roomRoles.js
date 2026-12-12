import { ROOM_STATUS } from '../../constants/index.js'
import { socketError } from './socketHandler.js'

export function roomAuthority(room, userId) {
  if (room?.status !== ROOM_STATUS.OPEN) return 'none'
  if (String(room.hostId) === String(userId)) return 'host'
  if (room.deputyId && String(room.deputyId) === String(userId)) return 'deputy'
  return 'member'
}

export function assertRoomAuthority(room, userId, hostOnly = false) {
  const authority = roomAuthority(room, userId)
  if (authority === 'host' || (authority === 'deputy' && !hostOnly)) return
  throw socketError(hostOnly ? 'NOT_HOST' : 'NOT_MODERATOR',
    hostOnly ? 'Chỉ chủ phòng được thực hiện thao tác này.' : 'Chỉ chủ phòng hoặc phó phòng được thực hiện thao tác này.')
}

export function successionOrder(room, onlineParticipants) {
  return [...onlineParticipants].sort((a, b) =>
    Number(String(b.userId) === String(room.deputyId)) - Number(String(a.userId) === String(room.deputyId)) ||
    new Date(a.enteredAt || a.joinedAt) - new Date(b.enteredAt || b.joinedAt) ||
    String(a._id).localeCompare(String(b._id)))
}
