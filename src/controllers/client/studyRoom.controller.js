import { StatusCodes } from 'http-status-codes'

import { studyRoomService } from '../../services/client/index.js'
import roomAdmission from '../../services/client/roomAdmission.service.js'
import { withRoomMutation } from '../../sockets/utils/roomMutationLock.js'
import { getIO } from '../../sockets/index.js'
import { roomRealtimeService } from '../../sockets/services/index.js'
import { catchAsync, response } from '../../utils/index.js'

const roomCredentials = (req) => ({ sessionId: req.user.sessionId, deviceId: req.get('x-device-id') })

const create = catchAsync(async (req, res) => {
  const room = await studyRoomService.create(req.user._id, req.body)
  res.status(StatusCodes.CREATED).json(response(StatusCodes.CREATED, 'Tạo phòng học thành công.', room))
})

const list = catchAsync(async (req, res) => {
  const data = await studyRoomService.list(req.validatedQuery)
  res.status(StatusCodes.OK).json(response(StatusCodes.OK, 'Lấy danh sách phòng học thành công.', data))
})

const joinByCode = catchAsync(async (req, res) => {
  const { room, pending } = await roomAdmission.join(req.user._id, req.body)
  const status = pending ? StatusCodes.ACCEPTED : StatusCodes.OK
  res.status(status).json(response(status, pending ? 'Đã gửi yêu cầu tham gia.' : 'Đã giữ chỗ.', pending || room))
})

const cancelReservation = catchAsync(async (req, res) => {
  await withRoomMutation(() => studyRoomService.cancelReservation(req.params.id, req.user._id, req.body.reservationExpiresAt))
  res.status(StatusCodes.NO_CONTENT).end()
})

const getById = catchAsync(async (req, res) => {
  const room = await studyRoomService.getById(req.params.id, req.user._id)
  res.status(StatusCodes.OK).json(response(StatusCodes.OK, 'Lấy thông tin phòng học thành công.', room))
})

const listMessages = catchAsync(async (req, res) => {
  const messages = await studyRoomService.listMessages(req.params.id, req.user._id, req.validatedQuery)
  res.status(StatusCodes.OK).json(response(StatusCodes.OK, 'Lấy tin nhắn phòng học thành công.', messages))
})

const leaderboard = catchAsync(async (req, res) => {
  const data = await studyRoomService.leaderboard(req.params.id, req.user._id)
  res.status(StatusCodes.OK).json(response(StatusCodes.OK, 'Lấy bảng xếp hạng thành công.', data))
})

const getSummary = catchAsync(async (req, res) => {
  const data = await studyRoomService.getSummary(req.params.id, req.user._id)
  res.status(StatusCodes.OK).json(response(StatusCodes.OK, 'Lấy tổng kết phòng học thành công.', data))
})

const mediaToken = catchAsync(async (req, res) => {
  const deviceId = req.get('x-device-id')
  const data = await studyRoomService.mediaToken(req.params.id, req.user._id, {
    deviceId,
    sessionId: req.user.sessionId
  })
  res.status(StatusCodes.OK).json(response(StatusCodes.OK, 'Tạo media token thành công.', data))
})

const close = catchAsync(async (req, res) => {
  const current = await studyRoomService.getOwnedRoom(req.user._id)
  if (String(current?._id) !== req.params.id) return res.status(403).json(response(403, 'Chỉ chủ phòng được kết thúc phòng.'))
  if (current.status === 'open') await studyRoomService.assertJoinedParticipant(req.params.id, req.user._id, roomCredentials(req))
  const room = await roomRealtimeService.closeRoom(getIO().of('/study-rooms'), req.params.id, req.user._id)
  res.status(StatusCodes.OK).json(response(StatusCodes.OK, 'Đóng phòng học thành công.', room))
})

const owned = catchAsync(async (req, res) => {
  const room = await studyRoomService.getOwnedRoom(req.user._id)
  const preview = room && { _id: room._id, title: room.title, status: room.status }
  res.json(response(200, 'Phòng của tôi.', preview))
})
const ownRequest = catchAsync(async (req, res) => {
  res.json(response(200, 'Yêu cầu của tôi.', await roomAdmission.readMine(req.user._id, req.params.id)))
})
const requestList = catchAsync(async (req, res) => {
  res.json(response(200, 'Danh sách chờ.', await roomAdmission.listRequests(req.params.id, req.user._id, roomCredentials(req))))
})
const decide = catchAsync(async (req, res) => {
  res.json(response(200, 'Đã xử lý yêu cầu.', await roomAdmission.decide(
    req.params.id, req.user._id, req.params.requestId, req.params.requestId ? req.body.accept : true, roomCredentials(req)
  )))
})
const cancelRequest = catchAsync(async (req, res) => {
  await roomAdmission.cancel(req.params.id, req.user._id)
  res.status(204).end()
})

export default {
  owned, ownRequest, requestList, decide, cancelRequest,
  create,
  list,
  joinByCode,
  cancelReservation,
  getById,
  listMessages,
  leaderboard,
  getSummary,
  mediaToken,
  close
}
