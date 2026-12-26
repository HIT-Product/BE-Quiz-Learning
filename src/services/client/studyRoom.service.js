import { customAlphabet } from 'nanoid'
import { StatusCodes } from 'http-status-codes'

import { studyRoomModel, roomParticipantModel, roomMessageModel, userModel } from '../../models/index.js'
import roomJoinRequestModel, { REQUEST_STATUS } from '../../models/roomJoinRequest.model.js'
import roomMediaService from './roomMedia.service.js'
import roomSessionService from '../../sockets/services/roomSession.service.js'
import { withRoomMutation } from '../../sockets/utils/roomMutationLock.js'
import { notifyDirectory, notifyIdentity } from '../../sockets/utils/roomEvents.js'
import { ApiError, escapeRegex } from '../../utils/index.js'
import { ROOM_STATUS, ROOM_ROLE, ROOM_VISIBILITY, ROOM_LIMITS } from '../../constants/index.js'

// Tránh ký tự dễ nhầm.
const generateRoomCode = customAlphabet('23456789ABCDEFGHJKMNPQRSTUVWXYZ', ROOM_LIMITS.ROOM_CODE_LENGTH)

const findOpenRoom = async (roomId) => {
  const room = await studyRoomModel.findOne({ _id: roomId, status: ROOM_STATUS.OPEN })
  if (!room) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Phòng học không tồn tại hoặc đã đóng.')
  }
  return room
}

const assertParticipant = async (roomId, userId) => {
  const participant = await roomParticipantModel.findOne({ roomId, userId })
  if (!participant || participant.bannedAt) {
    // Không làm lộ phòng.
    throw new ApiError(StatusCodes.NOT_FOUND, 'Phòng học không tồn tại hoặc bạn chưa tham gia.')
  }
  return participant
}

const joinedFilter = {
  $or: [{ enteredAt: { $type: 'date' } }, { enteredAt: { $exists: false }, joinExpiresAt: null }]
}

const activeParticipantFilter = (roomId, userId) => ({
  roomId,
  userId,
  leftAt: null,
  kickedAt: null,
  bannedAt: null,
  $and: [
    { $or: [{ joinExpiresAt: null }, { joinExpiresAt: { $gt: new Date() } }] },
    { $or: [{ disconnectDeadline: null }, { disconnectDeadline: { $gt: new Date() } }] }
  ]
})

const assertActiveParticipant = async (roomId, userId) => {
  const participant = await roomParticipantModel.findOne(activeParticipantFilter(roomId, userId))
  if (!participant) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Phong hoc khong ton tai hoac ban khong con trong phong.')
  }
  if (participant.joinExpiresAt && participant.admissionRequestId && !(await roomJoinRequestModel.exists({
    _id: participant.admissionRequestId, userId, roomId, status: REQUEST_STATUS.APPROVED, expiresAt: { $gt: new Date() }
  }))) throw new ApiError(StatusCodes.NOT_FOUND, 'Bạn chưa có lượt vào phòng hợp lệ.')
  return participant
}

const assertJoinedParticipant = async (roomId, userId, credentials) => {
  const [room, participant, device] = await Promise.all([
    findOpenRoom(roomId),
    roomParticipantModel.findOne({ roomId, userId, leftAt: null, kickedAt: null, bannedAt: null, joinExpiresAt: null }),
    roomSessionService.getActiveDevice(userId)
  ])
  if (!participant || participant.enteredAt === null || participant.disconnectDeadline || String(device?.roomId) !== String(roomId)) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Bạn chưa tham gia phòng học.')
  }
  if (credentials && (!credentials.deviceId || String(device.deviceId) !== String(credentials.deviceId) ||
    String(device.sessionId) !== String(credentials.sessionId))) {
    throw new ApiError(403, 'Phiên thiết bị này không điều khiển phòng.')
  }
  return { room, participant }
}

const activateParticipant = async (roomId, userId) => {
  const participant = await assertActiveParticipant(roomId, userId)
  const start = participant.joinExpiresAt ? new Date() : participant.enteredAt ?? participant.joinedAt
  const result = await roomParticipantModel.updateOne(activeParticipantFilter(roomId, userId), {
    $set: { joinExpiresAt: null, enteredAt: start, disconnectDeadline: null },
    $unset: { disconnectGeneration: 1 }
  })
  if (!result.matchedCount) throw new ApiError(StatusCodes.NOT_FOUND, 'Lượt giữ chỗ đã hết hạn hoặc đã bị hủy.')
  if (participant.admissionRequestId) {
    await roomJoinRequestModel.updateOne({ _id: participant.admissionRequestId, status: REQUEST_STATUS.APPROVED },
      { $set: { status: REQUEST_STATUS.JOINED, active: false, purgeAt: new Date(Date.now() + 86400000) } })
    notifyIdentity(userId, 'room:join-request-updated', { roomId: String(roomId) })
  }
}

const cancelReservation = async (roomId, userId, reservationExpiresAt) => {
  await roomParticipantModel.updateOne(
    { roomId, userId, leftAt: null, joinExpiresAt: reservationExpiresAt },
    { $set: { leftAt: new Date(), joinExpiresAt: null } }
  )
}

// [POST] /study-rooms
const getOwnedRoom = (hostId) => studyRoomModel.findOne({ hostId, status: { $in: [ROOM_STATUS.OPEN, ROOM_STATUS.CLOSING] } })

const create = (hostId, payload) => withRoomMutation(async (assertLock) => {
  if (await getOwnedRoom(hostId)) throw Object.assign(new ApiError(409, 'Bạn đang có một phòng mở.'), { code: 'ACTIVE_ROOM_EXISTS' })
  if (await roomJoinRequestModel.exists({ userId: hostId, active: true, expiresAt: { $gt: new Date() } })) {
    throw Object.assign(new ApiError(409, 'Hãy hủy yêu cầu tham gia trước khi tạo phòng.'), { code: 'REQUEST_PENDING' })
  }
  if (await roomParticipantModel.exists({ userId: hostId, leftAt: null,
    $or: [{ joinExpiresAt: null }, { joinExpiresAt: { $gt: new Date() } }] })) {
    throw Object.assign(new ApiError(409, 'Bạn đang tham gia một phòng học.'), { code: 'ACTIVE_ROOM_CONFLICT' })
  }
  for (let attempt = 1; attempt <= ROOM_LIMITS.ROOM_CODE_RETRY_MAX; attempt += 1) {
    let room = null
    try {
      await assertLock()
      room = await studyRoomModel.create({
        ...payload,
        hostId,
        creatorId: hostId,
        ownerSlot: hostId,
        roomCode: generateRoomCode(),
        emptySince: new Date()
      })

      await reserveParticipant({
        roomId: room._id,
        userId: hostId,
        role: ROOM_ROLE.HOST
      })
      notifyDirectory(room)
      return room
    } catch (error) {
      if (room?._id) {
        await studyRoomModel.deleteOne({ _id: room._id })
      }

      const duplicateRoomCode = error?.code === 11000 && Boolean(error?.keyPattern?.roomCode)
      const duplicateActiveUser = error?.code === 11000 && String(error?.message).includes('one_active_room_per_user')

      if (duplicateActiveUser || error?.code === 'ACTIVE_ROOM_CONFLICT') {
        throw new ApiError(StatusCodes.CONFLICT, 'Bạn đang ở trong một phòng học.')
      }
      if (error?.code === 11000 && error?.keyPattern?.ownerSlot) {
        throw Object.assign(new ApiError(409, 'Bạn đang có một phòng mở.'), { code: 'ACTIVE_ROOM_EXISTS' })
      }
      if (!duplicateRoomCode) throw error
    }
  }

  throw new ApiError(StatusCodes.CONFLICT, 'Không thể tạo mã phòng duy nhất. Vui lòng thử lại.')
})

// [GET] /study-rooms
const list = async ({ page, limit, keyword }) => {
  const filter = { visibility: ROOM_VISIBILITY.PUBLIC, status: ROOM_STATUS.OPEN }
  if (keyword) filter.title = { $regex: escapeRegex(keyword), $options: 'i' }

  const [items, total] = await Promise.all([
    studyRoomModel
      .find(filter)
      .select('title settings.requireApproval hostId maxParticipants visibility emptySince')
      .populate('hostId', 'displayName avatar avatarUrl')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    studyRoomModel.countDocuments(filter)
  ])

  const counts = await Promise.all(items.map(({ _id }) => roomSessionService.countPresence(String(_id))))
  return { items: items.map((room, i) => ({ ...room, onlineCount: counts[i] })), pagination: { page, limit, total } }
}

const ensureCapacity = async (room, userId) => {
  const count = await roomParticipantModel.countDocuments({
    roomId: room._id, userId: { $ne: userId }, leftAt: null, bannedAt: null, kickedAt: null,
    $or: [{ joinExpiresAt: null }, { joinExpiresAt: { $gt: new Date() } }]
  })
  if (count >= room.maxParticipants) {
    throw Object.assign(new ApiError(409, 'Phòng đã đầy.'), { code: 'ROOM_FULL' })
  }
}

// [GET] /study-rooms/:id
const getById = async (roomId, userId) => {
  const room = await findOpenRoom(roomId)
  const participant = await assertActiveParticipant(roomId, userId)
  const safeRoom = room.toObject()
  if (String(room.hostId) !== String(userId)) delete safeRoom.roomCode
  return { ...safeRoom, reservationExpiresAt: participant.joinExpiresAt,
    approvedEntry: Boolean(participant.admissionRequestId) }
}

// [GET] /study-rooms/:id/messages
const listMessages = async (roomId, userId, { before, limit }) => {
  const { room } = await assertJoinedParticipant(roomId, userId)
  if (room.settings.chatEnabled === false) throw new ApiError(403, 'Chat đang tắt trong phòng này.')

  const filter = { roomId, deletedAt: null }
  if (before) filter.createdAt = { $lt: before }

  const messages = await roomMessageModel
    .find(filter)
    .populate('senderId', 'displayName avatarUrl')
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean()

  return messages.reverse()
}

// [GET] /study-rooms/:id/leaderboard
const leaderboard = async (roomId, userId) => {
  const { room } = await assertJoinedParticipant(roomId, userId)
  if (room.settings.leaderboardEnabled === false) throw new ApiError(403, 'Bảng xếp hạng đang tắt.')
  return roomParticipantModel
    .find({ roomId, bannedAt: null, ...joinedFilter })
    .populate('userId', 'displayName avatarUrl')
    .sort({ studySeconds: -1 })
    .limit(50)
    .lean()
}

const getSummary = async (roomId, userId) => {
  const participant = await assertParticipant(roomId, userId)
  if (participant.enteredAt === null || participant.joinExpiresAt) throw new ApiError(404, 'Bạn chưa tham gia phòng học.')
  const room = await studyRoomModel
    .findById(roomId)
    .select('title status createdAt closedAt settings.leaderboardEnabled')
    .lean()
  if (!room) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Không tìm thấy phòng học.')
  }
  if (room.status !== ROOM_STATUS.CLOSED) {
    throw new ApiError(StatusCodes.CONFLICT, 'Phòng học chưa kết thúc.')
  }

  const participants = { roomId: participant.roomId, bannedAt: null, ...joinedFilter }
  const showLeaderboard = room.settings?.leaderboardEnabled !== false
  const [[stats], leaders] = await Promise.all([
    roomParticipantModel.aggregate([
      { $match: participants },
      {
        $group: {
          _id: null,
          participantCount: { $sum: 1 },
          totalSeconds: { $sum: '$studySeconds' },
          personalSeconds: {
            $sum: { $cond: [{ $eq: ['$userId', participant.userId] }, '$studySeconds', 0] }
          }
        }
      },
      { $project: { _id: 0 } }
    ]),
    showLeaderboard
      ? roomParticipantModel
          .find(participants)
          .select('userId studySeconds')
          .populate('userId', 'displayName avatarUrl')
          .sort({ studySeconds: -1, _id: 1 })
          .limit(5)
          .lean()
      : null
  ])

  return {
    room: { _id: room._id, title: room.title, createdAt: room.createdAt, closedAt: room.closedAt },
    stats: stats ?? { participantCount: 0, totalSeconds: 0, personalSeconds: 0 },
    leaderboard: leaders
  }
}

// [POST] /study-rooms/:id/media-token
const mediaToken = async (roomId, userId, { deviceId, sessionId }) => {
  const room = await findOpenRoom(roomId)
  const [, user] = await Promise.all([
    assertJoinedParticipant(roomId, userId),
    userModel.findById(userId).select('displayName').lean()
  ])
  if (!user) throw new ApiError(StatusCodes.NOT_FOUND, 'Người dùng không tồn tại.')

  return roomMediaService.issueParticipantToken({
    room,
    user,
    deviceId,
    sessionId
  })
}

const reservationExpiry = () => new Date(Date.now() + ROOM_LIMITS.JOIN_RESERVATION_SECONDS * 1000)

const reserveParticipant = async ({ roomId, userId, role = ROOM_ROLE.MEMBER, admissionRequestId, expiresAt }) => {
  const now = new Date()
  await roomParticipantModel.updateMany(
    { userId, leftAt: null, joinExpiresAt: { $lt: now } },
    { $set: { leftAt: now, joinExpiresAt: null } }
  )

  const existing = await roomParticipantModel.findOne({ roomId, userId })
  if (existing?.bannedAt) {
    throw new ApiError(StatusCodes.FORBIDDEN, 'Bạn đã bị chặn khỏi phòng này.')
  }

  if (existing?.leftAt === null && existing.joinExpiresAt === null) {
    return existing
  }
  const reservation = { joinedAt: now, joinExpiresAt: expiresAt ?? reservationExpiry(), leftAt: null, kickedAt: null, disconnectDeadline: null }
  if (admissionRequestId) reservation.admissionRequestId = admissionRequestId
  if (existing) {
    const renewed = await roomParticipantModel.findOneAndUpdate(
      { _id: existing._id, bannedAt: null, $or: [{ leftAt: { $ne: null } }, { joinExpiresAt: { $ne: null } }] },
      { $set: reservation, ...(admissionRequestId ? {} : { $unset: { admissionRequestId: 1 } }) },
      { returnDocument: 'after' }
    )
    return renewed ?? (await assertActiveParticipant(roomId, userId))
  }

  return roomParticipantModel.create({
    roomId, userId, role, enteredAt: null, ...reservation
  }).catch(error => {
    if (error?.code === 11000 && (error.keyPattern?.userId || error.message.includes('one_active_room_per_user'))) {
      throw Object.assign(new ApiError(409, 'Bạn đang ở trong một phòng học khác.'), { code: 'ACTIVE_ROOM_CONFLICT' })
    }
    throw error
  })
}

export default {
  create,
  list,
  getOwnedRoom,
  ensureCapacity,
  reserveParticipant,
  cancelReservation,
  activateParticipant,
  getById,
  listMessages,
  leaderboard,
  getSummary,
  mediaToken,
  assertParticipant,
  assertActiveParticipant,
  assertJoinedParticipant,
  findOpenRoom
}
