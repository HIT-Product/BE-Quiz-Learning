import { randomUUID } from 'node:crypto'
import { redisClient } from '../../configs/redis.config.js'
import ApiError from '../../utils/ApiError.js'

export async function withDeckWriteLock(deckId, write) {
  const key = 'lock:flashcard-ai:' + String(deckId).toLowerCase()
  const token = randomUUID()
  if (!await redisClient.set(key, token, 'PX', 30000, 'NX')) {
    throw new ApiError(423, 'Một lượt lưu đang xử lý. Hãy thử lại sau.')
  }

  // Renew during a slow database write. Release and renew only our own lease.
  const matches = 'if redis.call("get", KEYS[1]) == ARGV[1] then '
  const renewal = setInterval(() => {
    redisClient.eval(matches + 'return redis.call("pexpire", KEYS[1], 30000) else return 0 end', 1, key, token)
      .catch(() => {})
  }, 10000)
  renewal.unref()
  try {
    return await write()
  } finally {
    clearInterval(renewal)
    await redisClient.eval(matches + 'return redis.call("del", KEYS[1]) else return 0 end', 1, key, token)
      .catch(() => {})
  }
}
