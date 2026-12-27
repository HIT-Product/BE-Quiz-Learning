import { Server } from 'socket.io'
import { createAdapter } from '@socket.io/redis-adapter'

import { envConfig } from '../configs/index.js'
import { SOCIAL_SOCKET_EVENT } from '../constants/index.js'
import { sessionModel } from '../models/index.js'
import { createRedisClient } from '../configs/redis.config.js'
import { logger } from '../utils/index.js'
import socketAuthMiddleware from './middlewares/socketAuth.middleware.js'
import { setRoomNamespace } from './utils/roomEvents.js'
import registerRoomHandlers from './handlers/room.handler.js'
import registerChatHandlers from './handlers/chat.handler.js'
import registerPomodoroHandlers from './handlers/pomodoro.handler.js'
import registerSocialHandlers from './handlers/social.handler.js'
import { updatesChannel } from '../services/client/notificationDelivery.js'
import { redisClient } from '../configs/redis.config.js'

let io = null

const initSocket = (httpServer) => {
  io = new Server(httpServer, {
    cors: {
      origin: envConfig.server.nodeEnv === 'development' ? true : envConfig.server.clientUrl,
      credentials: true
    },
    // Giới hạn payload.
    maxHttpBufferSize: 1e4,
    pingInterval: 25000,
    pingTimeout: 20000
  })

  // Dùng khi chạy nhiều instance.
  // const pubClient = createRedisClient()
  // const subClient = pubClient.duplicate()
  // io.adapter(createAdapter(pubClient, subClient))

  const nsp = io.of('/study-rooms')
  setRoomNamespace(nsp)
  nsp.use(socketAuthMiddleware)

  nsp.on('connection', (socket) => {
    logger.info(`Socket connected: user=${socket.user._id} sid=${socket.id}`)
    registerRoomHandlers(nsp, socket)
    registerChatHandlers(nsp, socket)
    registerPomodoroHandlers(nsp, socket)
    registerSocialHandlers(nsp, socket)

    socket.on('error', (err) => logger.error(`Socket error: ${err.message}`))
  })

  const social = io.of('/social')
  const updates = createRedisClient()
  updates.on('error', error => logger.warn('notification subscription: ' + error.name))
  updates.subscribe(updatesChannel).catch(error => logger.warn(error.name))
  updates.on('message', (_, id) => social.to('account:' + id).emit('notifications:refresh'))
  httpServer.once('close', () => updates.disconnect())
  social.use(socketAuthMiddleware)
  social.on('connection', (socket) => {
    socket.join(`session:${socket.user.sessionId}`)
    const key = 'notice:visible:' + socket.user._id + ':' + socket.data.deviceId
    socket.on('notifications:visible', visible => {
      if (visible === true) {
        redisClient.multi().zremrangebyscore(key, 0, Date.now() - 35000).zadd(key, Date.now(), socket.id).expire(key, 40).exec().catch(() => {})
      } else redisClient.zrem(key, socket.id).catch(() => {})
    })
    socket.on('disconnect', () => redisClient.zrem(key, socket.id).catch(() => {}))
    registerSocialHandlers(social, socket)
  })

  return io
}

const getIO = () => {
  if (!io) throw new Error('Socket.io chưa được khởi tạo')
  return io
}

const emitDirectMessage = async (recipientId, message) => {
  if (!io) return
  // Only deliver to sessions that still exist when the message is saved.
  const sessionIds = await sessionModel.distinct('_id', { userId: recipientId, expiresAt: { $gt: new Date() } })
  if (!sessionIds.length) return
  io.of('/social')
    .to(sessionIds.map((sessionId) => `session:${sessionId}`))
    .emit(SOCIAL_SOCKET_EVENT.DM_NEW, message)
}

function disconnectAccount(userId) {
  if (!io) return
  for (const namespace of ['/study-rooms', '/social']) {
    io.of(namespace).in(`account:${userId}`).disconnectSockets(true)
  }
}

export { initSocket, getIO, emitDirectMessage, disconnectAccount }
