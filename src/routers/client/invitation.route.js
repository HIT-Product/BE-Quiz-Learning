import { Router } from 'express'
import Joi from 'joi'
import { authMiddleware, validateMiddleware, rateLimitMiddleware } from '../../middlewares/index.js'
import { ApiError, catchAsync, response } from '../../utils/index.js'
import { toPairKey } from '../../utils/pairKey.js'
import { friendshipModel, userBlockModel, studyRoomModel, roomParticipantModel } from '../../models/index.js'
import { FRIENDSHIP_STATUS, ROOM_STATUS } from '../../constants/index.js'
import { Invitation } from '../../models/notificationDelivery.model.js'
import rooms from '../../services/client/studyRoom.service.js'
import { deliver } from '../../services/client/notificationDelivery.js'

const router = Router()
const id = Joi.string().hex().length(24).required()
const check = (body) =>
  validateMiddleware({ params: Joi.object({ id }), ...(body && { body: Joi.object(body).required() }) })
const send = (res, data) => res.json(response(200, 'Thành công.', data))
const limited = rateLimitMiddleware({
  keyPrefix: 'room:invite',
  max: 20,
  windowSec: 60,
  message: 'Bạn gửi lời mời quá nhanh.'
})

async function eligible(sender, recipient) {
  if (
    String(sender) === String(recipient) ||
    !(await friendshipModel.exists({ ...toPairKey(sender, recipient), status: FRIENDSHIP_STATUS.ACCEPTED })) ||
    (await userBlockModel.exists({
      $or: [
        { blockerId: sender, blockedId: recipient },
        { blockerId: recipient, blockedId: sender }
      ]
    }))
  ) {
    throw new ApiError(403, 'Chỉ có thể mời bạn bè.')
  }
}
router.patch(
  '/study-rooms/:id/invite-policy',
  authMiddleware,
  check({ enabled: Joi.boolean().strict().required() }),
  catchAsync(async (req, res) => {
    const room = await studyRoomModel.findOneAndUpdate(
      { _id: req.params.id, hostId: req.user._id, status: ROOM_STATUS.OPEN },
      { 'settings.membersCanInvite': req.body.enabled },
      { returnDocument: 'after' }
    )
    if (!room) throw new ApiError(403, 'Chỉ chủ phòng được đổi quyền mời.')
    send(res, { enabled: room.settings.membersCanInvite })
  })
)
router.post(
  '/study-rooms/:id/invitations',
  authMiddleware,
  limited,
  check({ recipient: id }),
  catchAsync(async (req, res) => {
    const { recipient } = req.body
    const sender = req.user._id
    const roomId = req.params.id
    const room = await rooms.findOpenRoom(roomId)
    await rooms.assertActiveParticipant(roomId, sender)
    if (String(room.hostId) !== sender && room.settings?.membersCanInvite === false)
      throw new ApiError(403, 'Chủ phòng đã tắt quyền mời.')
    await eligible(sender, recipient)
    if (
      await roomParticipantModel.exists({
        roomId,
        userId: recipient,
        $or: [{ bannedAt: { $ne: null } }, { leftAt: null, joinExpiresAt: null }]
      })
    ) {
      throw new ApiError(409, 'Không thể mời người này vào phòng.')
    }
    let invitation
    try {
      invitation = await Invitation.create({ roomId, sender, recipient })
    } catch (err) {
      if (err.code === 11000) throw new ApiError(409, 'Đã có lời mời đang chờ.')
      throw err
    }
    try {
      const delivered = await deliver({
        userId: recipient,
        actorId: sender,
        type: 'invite',
        entityId: invitation._id,
        dedupKey: 'invite:' + invitation.id,
        data: { body: room.title }
      })
      if (!delivered) throw new ApiError(409, 'Người này hiện không thể nhận lời mời.')
    } catch (error) {
      await Invitation.deleteOne({ _id: invitation._id })
      throw error
    }
    send(res, { id: invitation.id })
  })
)

async function getInvite(req) {
  const invite = await Invitation.findOne({ _id: req.params.id, recipient: req.user._id })
  if (!invite) throw new ApiError(404, 'Lời mời không còn hiệu lực.')
  return invite
}
router.get(
  '/study-room-invitations/:id',
  authMiddleware,
  check(),
  catchAsync(async (req, res) => {
    const invite = await getInvite(req)
    const room = await rooms.findOpenRoom(invite.roomId)
    send(res, { state: invite.state, title: room.title })
  })
)
router.patch(
  '/study-room-invitations/:id',
  authMiddleware,
  check({ action: Joi.string().valid('accept', 'decline').required() }),
  catchAsync(async (req, res) => {
    const invite = await getInvite(req)
    const accept = req.body.action === 'accept'
    const state = accept ? 'accepted' : 'declined'
    const claimed = await Invitation.updateOne({ _id: invite.id, state: 'pending' }, { state })
    if (!claimed.modifiedCount) throw new ApiError(409, 'Lời mời đã được xử lý.')
    if (!accept) return send(res, { state })
    // Serialize invitation reservations for the last seat. The socket join still enforces the hard limit.
    const lease = new Date(Date.now() + 30000)
    let locked = false
    try {
      await eligible(invite.sender, invite.recipient)
      const room = await studyRoomModel.findOneAndUpdate(
        {
          _id: invite.roomId,
          status: ROOM_STATUS.OPEN,
          $or: [{ inviteReservation: null }, { inviteReservation: { $lt: new Date() } }]
        },
        { $set: { inviteReservation: lease } },
        { timestamps: false }
      )
      if (!room) throw new ApiError(409, 'Phòng đã đóng hoặc đang nhận thành viên. Vui lòng thử lại.')
      locked = true
      const count = await roomParticipantModel.countDocuments({
        roomId: room.id,
        leftAt: null,
        bannedAt: null,
        $or: [{ joinExpiresAt: null }, { joinExpiresAt: { $gt: new Date() } }]
      })
      if (count >= room.maxParticipants) throw new ApiError(409, 'Phòng đã đầy.')
      await rooms.joinByCode(req.user._id, room.roomCode)
      send(res, { state, roomId: room.id })
    } catch (err) {
      await Invitation.updateOne({ _id: invite.id }, { state: 'pending' })
      throw err
    } finally {
      if (locked)
        await studyRoomModel.updateOne(
          { _id: invite.roomId, inviteReservation: lease },
          { $unset: { inviteReservation: 1 } },
          { timestamps: false }
        )
    }
  })
)
export default router
