import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import mongoose from 'mongoose'
import { redisClient } from '../../src/configs/redis.config.js'
import { roomParticipantModel, studyRoomModel } from '../../src/models/index.js'
import { assertRoomAuthority, successionOrder } from '../../src/sockets/utils/roomRoles.js'
import { changeRoles, transferHostIfNeeded } from '../../src/sockets/services/roomGovernance.service.js'
import studyRoomService from '../../src/services/client/studyRoom.service.js'
import roomSessionService from '../../src/sockets/services/roomSession.service.js'

after(() => redisClient.disconnect())

const id = () => new mongoose.Types.ObjectId()
const ids = { host: id(), deputy: id(), first: id(), later: id() }
const participants = [ids.first, ids.later, ids.deputy].map((userId, index) => ({
  _id: id(), userId, enteredAt: new Date(index * 1000)
}))
const roomFor = (overrides = {}) => ({
  _id: id(), status: 'open', hostId: ids.host, deputyId: ids.deputy, hostOfflineUntil: null,
  save: async () => {}, isModified: () => true, ...overrides
})
const namespace = {
  in: () => ({ fetchSockets: async () => participants.map(({ userId }) => ({ data: { userId } })) }),
  to: () => ({ emit: () => {} })
}

test('only host can transfer, end, ban, and replace deputies; both live roles can moderate', () => {
  const room = roomFor()
  assert.doesNotThrow(() => assertRoomAuthority(room, ids.host, true))
  assert.doesNotThrow(() => assertRoomAuthority(room, ids.deputy))
  assert.throws(() => assertRoomAuthority(room, ids.deputy, true), { code: 'NOT_HOST' })
  assert.throws(() => assertRoomAuthority(room, ids.first), { code: 'NOT_MODERATOR' })
  assert.throws(() => assertRoomAuthority({ ...room, status: 'closing' }, ids.host, true), { code: 'NOT_HOST' })
})

test('succession prioritizes an online deputy and then the earliest actual entry', () => {
  const room = roomFor()
  assert.equal(successionOrder(room, participants)[0].userId, ids.deputy)
  assert.equal(successionOrder(room, participants.slice(0, 2))[0].userId, ids.first)
})

test('permanent handoff promotes deputy and immediately removes former host authority', async (t) => {
  const room = roomFor({ hostOfflineUntil: new Date() })
  t.mock.method(studyRoomModel, 'findOne', async () => room)
  t.mock.method(studyRoomModel, 'exists', async () => false)
  t.mock.method(roomParticipantModel, 'find', () => ({ lean: async () => participants }))
  await transferHostIfNeeded(namespace, room._id, ids.host)
  assert.equal(room.hostId, ids.deputy)
  assert.equal(room.ownerSlot, ids.deputy)
  assert.equal(room.deputyId, null)
  assert.equal(room.hostOfflineUntil, null)
  assert.throws(() => assertRoomAuthority(room, ids.host, true), { code: 'NOT_HOST' })
})

test('a deputy cannot appoint another deputy or transfer ownership', async () => {
  const room = roomFor()
  await assert.rejects(changeRoles(namespace, room, ids.deputy, ids.first, 'deputy'), { code: 'NOT_HOST' })
  await assert.rejects(changeRoles(namespace, room, ids.deputy, ids.first, 'transfer'), { code: 'NOT_HOST' })
})

test('disconnected or unjoined members have no access to live room data', async (t) => {
  const room = roomFor()
  t.mock.method(studyRoomModel, 'findOne', async () => room)
  t.mock.method(roomSessionService, 'getActiveDevice', async () => ({ roomId: room._id }))
  const state = { enteredAt: null, disconnectDeadline: null }
  t.mock.method(roomParticipantModel, 'findOne', async () => state)
  await assert.rejects(studyRoomService.assertJoinedParticipant(room._id, ids.deputy), { statusCode: 404 })
  state.enteredAt = new Date()
  state.disconnectDeadline = new Date(Date.now() + 20000)
  await assert.rejects(studyRoomService.assertJoinedParticipant(room._id, ids.deputy), { statusCode: 404 })
  state.disconnectDeadline = null
  assert.equal((await studyRoomService.assertJoinedParticipant(room._id, ids.deputy)).room, room)
})
