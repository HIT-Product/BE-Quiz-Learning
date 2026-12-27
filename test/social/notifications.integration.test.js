import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import mongoose from 'mongoose'
import express from 'express'

// Only a fresh, isolated local database. Never use the application's configured database.
const port = Number(process.env.NOTICE_TEST_MONGO_PORT)
test(
  'notification API: preferences, ownership, read watermark, invitations and admin targeting',
  { skip: !port },
  async (t) => {
    process.env.JWT_SECRET_LOGIN = randomUUID()
    process.env.JWT_EXPIRESIN_LOGIN = '5m'
    process.env.REDIS_URL = 'redis://127.0.0.1:1'
    const { redisClient } = await import('../../src/configs/redis.config.js')
    redisClient.disconnect()
    redisClient.publish = async () => 0
    redisClient.incr = async () => 2
    // Model the room mutation lock for concurrent invitation requests.
    const leases = new Map()
    redisClient.set = async (key, token) => {
      if (leases.has(key)) return null
      leases.set(key, token)
      return 'OK'
    }
    redisClient.eval = async (script, _, key, token) => {
      if (leases.get(key) !== token) return 0
      if (script.includes("'DEL'")) leases.delete(key)
      return 1
    }
    const { default: notice } = await import('../../src/routers/client/notification.route.js')
    const { default: invites } = await import('../../src/routers/client/invitation.route.js')
    const { default: admin } = await import('../../src/routers/admin/notification.route.js')
    const { deliver } = await import('../../src/services/client/notificationDelivery.js')
    const { userModel, sessionModel, friendshipModel, notificationModel } = await import('../../src/models/index.js')
    const { default: rooms } = await import('../../src/services/client/studyRoom.service.js')
    const { default: jwt } = await import('../../src/utils/jwt.js')
    await mongoose.connect('mongodb://127.0.0.1:' + port + '/test_notice_' + randomUUID(), {
      serverSelectionTimeoutMS: 5000
    })
    t.after(async () => {
      await mongoose.connection.dropDatabase()
      await mongoose.disconnect()
    })
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()))
    const app = express()
    app.use(express.json())
    app.use('/notifications', notice)
    app.use('/admin/notifications', admin)
    app.use(invites)
    app.use((err, req, res, next) => res.status(err.statusCode || 500).json({ message: err.message }))
    const srv = app.listen(0, '127.0.0.1')
    t.after(() => srv.close())
    async function account(name, role = 'user') {
      const user = await userModel.create({
        email: name + '@example.org',
        passwordHash: 'test',
        displayName: name,
        username: name,
        role
      })
      const session = await sessionModel.create({
        userId: user._id,
        tokenHash: randomUUID(),
        expiresAt: new Date(Date.now() + 60000)
      })
      const token = jwt.generateAccessToken(user, session._id)
      const request = async (path, method = 'GET', body, status = 200) => {
        const result = await fetch('http://127.0.0.1:' + srv.address().port + path, {
          method,
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          body: body && JSON.stringify(body)
        })
        const json = await result.json()
        assert.ok([status].flat().includes(result.status), JSON.stringify(json))
        return json.data
      }
      return { id: user.id, request, email: user.email }
    }
    const a = await account('alice'),
      b = await account('bravo'),
      root = await account('manager', 'admin')
    const prefs = '/notifications/preferences'
    const set = await b.request(prefs, 'PATCH', { time: '21:15', channels: { messages: { inbox: false, push: true } } })
    assert.equal(set.time, '21:15')
    assert.equal(set.channels.study.inbox, true)
    await b.request(prefs, 'PATCH', { time: '25:00' }, 400)
    const event = { userId: b.id, actorId: a.id, type: 'friend_request_received', dedupKey: 'friend:1' }
    const first = await deliver(event)
    await deliver(event)
    await deliver({ ...event, dedupKey: 'friend:2' })
    assert.equal((await b.request('/notifications')).unreadCount, 2)
    await a.request('/notifications/' + first, 'GET', null, 404)
    await a.request('/notifications/' + first + '/read', 'PATCH', {})
    assert.equal((await b.request('/notifications/read-all', 'PATCH', { through: first })).count, 1)
    assert.equal((await b.request('/notifications?unread=true')).items.length, 1)
    const room = await rooms.create(a.id, { title: 'Study group', settings: { requireApproval: false } })
    const target = '/study-rooms/' + room.id
    await b.request(target + '/invite-policy', 'PATCH', { enabled: false }, 403)
    await a.request(target + '/invitations', 'POST', { recipient: b.id }, 403)
    const [userA, userB] = [a.id, b.id].sort()
    await friendshipModel.create({
      userA,
      userB,
      requesterId: a.id,
      addresseeId: b.id,
      status: 'accepted',
      requestedAt: new Date()
    })
    const invitation = await a.request(target + '/invitations', 'POST', { recipient: b.id })
    const address = '/study-room-invitations/' + invitation.id
    await a.request(address, 'GET', null, 404)
    const joined = await b.request(address, 'PATCH', { action: 'accept' })
    assert.equal(joined.roomId, room.id)
    assert.equal(joined.pending, false)
    await b.request(address, 'PATCH', { action: 'accept' }, 409)
    const payload = { audience: 'individual', account: b.email, title: 'Title', body: 'News' }
    const url = '/admin/notifications'
    await a.request(url, 'GET', null, 403)
    assert.equal((await root.request(url + '/preview', 'POST', payload)).total, 1)
    payload.requestId = randomUUID()
    const job = await root.request(url, 'POST', payload)
    assert.equal((await root.request(url, 'POST', payload))._id, job._id)
    assert.equal((await root.request(url)).items.length, 1)
    assert.equal(await notificationModel.countDocuments({ userId: b.id }), 3)
    const { broadcast, dispatch, schedule } = await import('../../src/workers/notification.worker.js')
    await broadcast()
    await broadcast()
    assert.equal((await root.request(url)).items[0].state, 'completed')
    assert.equal(await notificationModel.countDocuments({ userId: b.id, type: 'announcement' }), 1)
    assert.equal(await notificationModel.countDocuments({ userId: a.id, type: 'announcement' }), 0)

    const sub = '/notifications/push/subscriptions'
    const device = {
      deviceId: randomUUID(),
      endpoint: 'https://fcm.googleapis.com/fcm/send/test',
      keys: { auth: 'A'.repeat(22), p256dh: 'B'.repeat(87) }
    }
    const registration = await b.request(sub, 'PUT', device)
    assert.equal((await b.request(sub + '/' + registration.id)).active, true)
    const received = []
    const send = async (_, data) => received.push(JSON.parse(data))
    const dm = (key) => deliver({ ...event, type: 'direct_message', dedupKey: key })
    redisClient.zcount = async () => 1
    await dm('msg1')
    await dispatch(send)
    assert.equal(received.length, 1)
    assert.equal(await notificationModel.countDocuments({ userId: b.id, type: 'direct_message', inbox: true }), 0)
    await b.request(prefs, 'PATCH', { channels: { messages: { inbox: true, push: true } } })
    await dm('msg2')
    await dispatch(send)
    assert.equal(received.length, 1)
    redisClient.zcount = async () => 0
    await dm('msg3')
    await dispatch(send)
    await dispatch(send)
    assert.equal(received.length, 2)
    assert.equal(received[1].title, 'Bạn có tin nhắn mới')
    await dm('msg4')
    await dispatch(async () => {
      throw Object.assign(Error('expired'), { statusCode: 410 })
    })
    assert.equal((await b.request(sub + '/' + registration.id)).active, false)
    const { toDateKey, shiftDateKey } = await import('../../src/services/client/studyActivity.service.js')
    const { studyActivityModel } = await import('../../src/models/index.js')
    const today = toDateKey()
    for (const day of [-2, -1, 0])
      await studyActivityModel.create({
        userId: a.id,
        dateKey: shiftDateKey(today, day),
        firstActivityAt: new Date(),
        lastActivityAt: new Date()
      })
    await userModel.updateOne({ _id: b.id }, { premiumUntil: new Date(shiftDateKey(today, 3) + 'T10:00:00+07:00') })
    await schedule(new Date())
    await schedule(new Date(today + 'T09:00:00+07:00'))
    await schedule(new Date(today + 'T21:15:00+07:00'))
    await schedule(new Date(today + 'T21:15:00+07:00'))
    assert.equal(await notificationModel.countDocuments({ userId: b.id, type: 'review' }), 1)
    assert.equal(await notificationModel.countDocuments({ userId: a.id, type: 'streak' }), 1)
    assert.equal(await notificationModel.countDocuments({ userId: b.id, type: 'premium' }), 1)
    const c = await account('charlie'),
      d = await account('delta')
    const { studyRoomModel } = await import('../../src/models/index.js')
    await studyRoomModel.updateOne({ _id: room.id }, { maxParticipants: 3 })
    for (const [left, right] of [
      [a, c],
      [b, d]
    ]) {
      const [userA, userB] = [left.id, right.id].sort()
      await friendshipModel.create({
        userA,
        userB,
        requesterId: left.id,
        addresseeId: right.id,
        status: 'accepted',
        requestedAt: new Date()
      })
    }
    await a.request(target + '/invite-policy', 'PATCH', { enabled: false })
    await b.request(target + '/invitations', 'POST', { recipient: d.id }, 403)
    await a.request(target + '/invite-policy', 'PATCH', { enabled: true })
    const firstInvite = await a.request(target + '/invitations', 'POST', { recipient: c.id })
    const secondInvite = await b.request(target + '/invitations', 'POST', { recipient: d.id })
    const results = await Promise.all([
      c.request('/study-room-invitations/' + firstInvite.id, 'PATCH', { action: 'accept' }, [200, 409]),
      d.request('/study-room-invitations/' + secondInvite.id, 'PATCH', { action: 'accept' }, [200, 409])
    ])
    assert.equal(results.filter((result) => result?.state === 'accepted').length, 1)
    await studyRoomModel.updateOne({ _id: room.id }, { 'settings.requireApproval': true, maxParticipants: 4 })
    const [waitingUser, retry] = results[0]?.state === 'accepted' ? [d, secondInvite] : [c, firstInvite]
    const waiting = await waitingUser.request('/study-room-invitations/' + retry.id, 'PATCH', { action: 'accept' })
    assert.equal(waiting.pending, true)
    const { default: admission } = await import('../../src/services/client/roomAdmission.service.js')
    assert.equal((await admission.readMine(waitingUser.id, room.id)).status, 'pending')
    await studyRoomModel.updateOne({ _id: room.id }, { status: 'closed' })
    await c.request('/study-room-invitations/' + firstInvite.id, 'GET', null, 404)
    assert.equal((await b.request('/notifications/count')).unreadCount, (await b.request('/notifications')).unreadCount)
    for (const [audience, total] of [
      ['all', 4],
      ['premium', 1],
      ['free', 3]
    ]) {
      const preview = await root.request(url + '/preview', 'POST', { title: 'hello', body: 'news', audience })
      assert.equal(preview.total, total)
    }
  }
)
