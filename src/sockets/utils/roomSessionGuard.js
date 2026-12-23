import roomSessionService from '../services/roomSession.service.js'
import { studyRoomModel, sessionModel } from '../../models/index.js'
import { ROOM_STATUS } from '../../constants/index.js'
import { socketError } from './socketHandler.js'

const assertCurrentRoomSession = async (socket, roomId) => {
  if (String(socket.data.roomId || '') !== String(roomId || '')) {
    throw socketError('NOT_PARTICIPANT', 'Bạn không ở trong phòng này.')
  }
  const [room, session] = await Promise.all([
    studyRoomModel.findOne({ _id: roomId, status: ROOM_STATUS.OPEN }),
    sessionModel.exists({ _id: socket.user.sessionId, userId: socket.user._id, expiresAt: { $gt: new Date() } })
  ])
  if (!room) throw socketError('ROOM_CLOSED', 'Phòng học đã kết thúc.')
  if (!session) throw socketError('UNAUTHORIZED', 'Phiên đăng nhập đã hết hạn.')
  await roomSessionService.assertDeviceOwner({
    userId: socket.user._id,
    roomId,
    socketId: socket.id,
    deviceId: socket.data.deviceId,
    generation: socket.data.generation
  })
  return room
}

export { assertCurrentRoomSession }
