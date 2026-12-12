import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import mongoose from 'mongoose'
import { redisClient } from '../../src/configs/redis.config.js'
import { studyRoomModel, roomParticipantModel } from '../../src/models/index.js'
import roomJoinRequestModel from '../../src/models/roomJoinRequest.model.js'
import studyRoomService from '../../src/services/client/studyRoom.service.js'
import roomAdmission from '../../src/services/client/roomAdmission.service.js'
import roomSessionService from '../../src/sockets/services/roomSession.service.js'
import { reconcileRooms } from '../../src/sockets/services/roomReconcile.service.js'
import { assertTestMongoUri } from './helpers/testContext.js'

const uri = process.env.STUDY_ROOM_TEST_MONGO_URI
const devices = new Map()
let lock
const id = () => new mongoose.Types.ObjectId()
const setup = { skip: !uri }

before(async () => {
  redisClient.disconnect()
  if (!uri) return
  assertTestMongoUri(uri)
  // A different database per execution. Redis leases and Socket.IO adapters are test doubles.
  const database = 'quiz_study_room_test_' + id()
  await mongoose.connect(uri, { dbName: database })
  await Promise.all([studyRoomModel.init(), roomParticipantModel.init(), roomJoinRequestModel.init()])
})

after(async () => {
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  }
})

function mockLease(testContext) {
  lock = null
  devices.clear()
  testContext.mock.method(redisClient, 'set', async (_key, token) => {
    if (lock) return null
    lock = token
    return 'OK'
  })
  testContext.mock.method(redisClient, 'eval', async (script, _keyCount, _key, token) => {
    if (lock !== token) return 0
    if (script.includes("'DEL'")) lock = null
    return 1
  })
  testContext.mock.method(roomSessionService, 'getActiveDevice', async (userId) => devices.get(String(userId)))
}

async function createRoom(hostId, settings = { requireApproval: true }, maxParticipants = 2) {
  return studyRoomService.create(hostId, { title: 'Kiểm thử phòng', visibility: 'public', settings, maxParticipants })
}

async function activate(room, userId) {
  devices.set(String(userId), { roomId: room._id, sessionId: 'test-session' })
  await studyRoomService.activateParticipant(room._id, userId)
}

test('only one room can be opened in concurrent creates by the same host', setup, async (t) => {
  mockLease(t)
  const host = id()
  const results = await Promise.allSettled([createRoom(host), createRoom(host)])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'ACTIVE_ROOM_EXISTS')
  assert.equal(await studyRoomModel.countDocuments({ hostId: host, status: 'open' }), 1)
})

test('pending has no reservation, and only the current host or deputy can approve', setup, async (t) => {
  mockLease(t)
  const host = id(), guest = id()
  const room = await createRoom(host)
  const { pending } = await roomAdmission.join(guest, { roomId: room._id })
  const repeated = await roomAdmission.join(guest, { roomId: room._id })
  assert.equal(String(repeated.pending.requestId), String(pending.requestId))
  assert.equal(await roomParticipantModel.countDocuments({ userId: guest }), 0)
  await assert.rejects(studyRoomService.assertActiveParticipant(room._id, guest), { statusCode: 404 })
  await assert.rejects(studyRoomService.listMessages(room._id, guest, { limit: 10 }), { statusCode: 404 })
  await assert.rejects(roomAdmission.decide(room._id, guest, pending.requestId, true), { statusCode: 404 })

  await activate(room, host)
  await roomAdmission.decide(room._id, host, pending.requestId, true)
  assert.equal((await roomAdmission.readMine(guest, room._id)).status, 'approved')
  const seat = await studyRoomService.assertActiveParticipant(room._id, guest)
  assert.equal(String(seat.admissionRequestId), String(pending.requestId))
  assert.equal((await studyRoomService.getById(room._id, guest)).roomCode, undefined)
  await assert.rejects(studyRoomService.assertJoinedParticipant(room._id, guest), { statusCode: 404 })
  await activate(room, guest)
  assert.equal((await roomAdmission.readMine(guest, room._id)).status, 'joined')
  await assert.rejects(roomAdmission.listRequests(room._id, guest), { code: 'NOT_MODERATOR' })
})

test('one pending request per account and two approvals cannot take the last seat', setup, async (t) => {
  mockLease(t)
  const host = id(), otherHost = id(), a = id(), b = id()
  const room = await createRoom(host)
  const other = await createRoom(otherHost)
  await activate(room, host)
  const first = (await roomAdmission.join(a, { roomId: room._id })).pending
  const second = (await roomAdmission.join(b, { roomId: room._id })).pending
  await assert.rejects(roomAdmission.join(a, { roomId: other._id }), { code: 'REQUEST_PENDING' })
  const results = await Promise.allSettled([
    roomAdmission.decide(room._id, host, first.requestId, true),
    roomAdmission.decide(room._id, host, second.requestId, true)
  ])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'ROOM_FULL')
  const waitingUser = results[0].status === 'fulfilled' ? b : a
  await roomAdmission.cancel(room._id, waitingUser)
  assert.equal((await roomAdmission.join(waitingUser, { roomId: other._id })).pending.status, 'pending')
})

test('approval expiration releases reservations and direct join by id honors private visibility', setup, async (t) => {
  mockLease(t)
  const creator = id(), guest = id()
  const room = await createRoom(creator)
  room.visibility = 'private'
  await room.save()
  await assert.rejects(roomAdmission.join(guest, { roomId: room._id }), { statusCode: 404 })
  const { pending } = await roomAdmission.join(guest, { roomCode: room.roomCode })
  await activate(room, creator)
  await roomAdmission.decide(room._id, creator, pending.requestId, true)
  await roomJoinRequestModel.updateOne({ _id: pending.requestId }, { $set: { expiresAt: new Date(Date.now() - 500) } })
  await assert.rejects(studyRoomService.assertActiveParticipant(room._id, guest), { statusCode: 404 })
  await roomAdmission.expireRequests({ userId: guest })
  assert.equal((await roomAdmission.readMine(guest, room._id)).status, 'expired')
  assert.equal(await roomParticipantModel.countDocuments({ roomId: room._id, userId: guest, leftAt: null }), 0)
})

test('maintenance respects real occupancy and expired grace, and closes a five-minute empty room', setup, async (t) => {
  mockLease(t)
  const host = id(), oldHost = id()
  const room = await createRoom(host)
  const empty = await createRoom(oldHost)
  await activate(room, host)
  const old = new Date(Date.now() - 5 * 60 * 1000 - 1500)
  await studyRoomModel.updateMany({ _id: { $in: [room._id, empty._id] } }, { $set: { emptySince: old } })
  await roomParticipantModel.updateOne({ roomId: empty._id }, { $set: { joinExpiresAt: old } })
  t.mock.method(roomSessionService, 'listPresenceEntries', async () => [])
  const nsp = {
    in: key => ({ fetchSockets: async () => key.endsWith(String(room._id)) ? [{ data: { userId: host } }] : [] }),
    to: () => ({ emit: () => {} })
  }
  const closed = []
  await reconcileRooms(nsp, {
    closeRoom: async (_, roomId) => { closed.push(roomId); return true },
    settleStudyTime: async () => {},
    markRoomBecameEmpty: async () => {},
    markParticipantLeft: async (roomId, userId) => roomParticipantModel.updateOne({ roomId, userId }, { $set: { leftAt: new Date() } })
  })
  assert.ok(closed.includes(String(empty._id)))
  assert.ok(!closed.includes(String(room._id)))
})
test('durable disconnect grace keeps the host in the first 20 seconds, then promotes the online deputy', setup, async (t) => {
  mockLease(t)
  const host = id(), deputy = id(), earliest = id(), guest = id()
  const room = await createRoom(host, { requireApproval: true }, 5)
  await activate(room, host)
  for (const person of [earliest, deputy]) {
    const pending = (await roomAdmission.join(person, { roomId: room._id })).pending
    await roomAdmission.decide(room._id, host, pending.requestId, true)
    await activate(room, person)
  }
  await studyRoomModel.updateOne({ _id: room._id }, { $set: { deputyId: deputy } })
  const guestRequest = (await roomAdmission.join(guest, { roomId: room._id })).pending
  const disconnect = async (deadline) => {
    await roomParticipantModel.updateOne({ roomId: room._id, userId: host }, { $set: { disconnectDeadline: deadline } })
    await studyRoomModel.updateOne({ _id: room._id }, { $set: { hostOfflineUntil: deadline } })
  }
  const nsp = {
    in: key => ({
      fetchSockets: async () => key.endsWith(String(room._id))
        ? [earliest, deputy].map(userId => ({ data: { userId } })) : []
    }),
    to: () => ({ emit: () => {} })
  }
  t.mock.method(roomSessionService, 'listPresenceEntries', async () => [])
  const hooks = {
    closeRoom: async () => false,
    settleStudyTime: async () => {},
    markRoomBecameEmpty: async () => {},
    markParticipantLeft: async (roomId, userId) => {
      await roomParticipantModel.updateOne({ roomId, userId }, { $set: { leftAt: new Date(), disconnectDeadline: null } })
    }
  }
  await disconnect(new Date(Date.now() + 5000))
  await reconcileRooms(nsp, hooks)
  assert.equal(String((await studyRoomModel.findById(room._id)).hostId), String(host))
  await assert.rejects(roomAdmission.listRequests(room._id, host), { statusCode: 404 })
  assert.equal((await roomAdmission.listRequests(room._id, deputy)).requests.length, 1)

  // Socket re-entry clears the departure deadline, so the old timer cannot transfer ownership.
  await activate(room, host)
  assert.equal((await roomParticipantModel.findOne({ roomId: room._id, userId: host })).disconnectDeadline, null)
  assert.equal(String((await studyRoomModel.findById(room._id)).hostId), String(host))

  await disconnect(new Date(Date.now() - 100))
  await reconcileRooms(nsp, hooks)
  const transferred = await studyRoomModel.findById(room._id)
  assert.equal(String(transferred.hostId), String(deputy))
  assert.equal(transferred.deputyId, null)
  assert.equal(transferred.hostOfflineUntil, null)
  await assert.rejects(roomAdmission.decide(room._id, host, guestRequest.requestId, true), { statusCode: 404 })
  assert.equal((await roomAdmission.decide(room._id, deputy, guestRequest.requestId, true)).processed, 1)
  assert.equal((await roomAdmission.join(host, { roomId: room._id })).pending.status, 'pending')
})
