import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { redisClient } from '../../configs/redis.config.js'
import { ApiError, logger } from '../../utils/index.js'

const key = 'study-rooms:mutation-lock'
const leaseMs = 30000
const renew = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end return 0"
const unlock = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0"

export async function withRoomMutation(action) {
  const token = randomUUID()
  const deadline = Date.now() + 3500
  while (await redisClient.set(key, token, 'PX', leaseMs, 'NX') !== 'OK') {
    if (Date.now() >= deadline) {
      throw Object.assign(new ApiError(503, 'Phòng học đang đồng bộ. Hãy thử lại.'), { code: 'ROOM_BUSY' })
    }
    await delay(35)
  }

  const assertLock = async () => {
    if (await redisClient.eval(renew, 1, key, token, leaseMs) !== 1) {
      throw Object.assign(new ApiError(503, 'Phiên cập nhật phòng đã hết hạn.'), { code: 'ROOM_BUSY' })
    }
  }

  const timer = setInterval(() => {
    assertLock().catch(error => logger.warn(`Study room lease renewal failed: ${error.message}`))
  }, leaseMs / 3).unref()
  try {
    return await action(assertLock)
  } finally {
    clearInterval(timer)
    await redisClient.eval(unlock, 1, key, token).catch(error => logger.warn(`Study room lease release failed: ${error.message}`))
  }
}
