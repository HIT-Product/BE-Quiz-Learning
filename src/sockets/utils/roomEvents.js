let namespace
export function setRoomNamespace(value) { namespace = value }

export function notifyIdentity(userId, event, payload) {
  if (userId) namespace?.to(`account:${userId}`).emit(event, payload)
}

export function notifyDirectory(room) {
  if (room?.visibility === 'public') namespace?.emit('room:directory-updated')
}
