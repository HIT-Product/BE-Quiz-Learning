import { redisClient } from '../../configs/redis.config.js'
import { ApiError, logger } from '../../utils/index.js'

const getConfig = () => {
  const { FLASHCARD_AI_ENABLED, FLASHCARD_AI_URL, FLASHCARD_AI_KEY, FLASHCARD_AI_MODELS } = process.env
  const models = [...new Set((FLASHCARD_AI_MODELS || '').split(',').map((part) => part.trim()).filter(Boolean))]
  return {
    enabled: FLASHCARD_AI_ENABLED === 'true' && Boolean(FLASHCARD_AI_URL && FLASHCARD_AI_KEY && models.length),
    url: FLASHCARD_AI_URL,
    key: FLASHCARD_AI_KEY,
    models: models.slice(0, 2)
  }
}

export const aiAvailable = () => getConfig().enabled

const consumeDailyRequest = `
  local count = tonumber(redis.call('GET', KEYS[1]) or '0')
  if count >= tonumber(ARGV[1]) then return 0 end
  if redis.call('INCR', KEYS[1]) == 1 then redis.call('EXPIRE', KEYS[1], 86400) end
  return 1
`

async function enforceDailyBudget() {
  const limit = Number(process.env.FLASHCARD_AI_DAILY_REQUEST_LIMIT)
  if (!Number.isSafeInteger(limit) || limit <= 0) return
  const day = new Date().toISOString().slice(0, 10)
  if (!await redisClient.eval(consumeDailyRequest, 1, 'rl:flashcard-ai:global:' + day, limit)) {
    throw new ApiError(429, 'Tính năng AI đã hết lượt hôm nay. Bạn vẫn có thể lưu thẻ đang duyệt.')
  }
}

export async function requestCards(instructions, input, decode, fetchCards = fetch) {
  const { enabled, url, key, models } = getConfig()
  if (!enabled) throw new ApiError(503, 'Tạo thẻ bằng AI hiện chưa khả dụng.')

  const timeoutMs = input.count > 20 ? 45000 : 20000
  for (const model of models) {
    await enforceDailyBudget()
    const started = Date.now()
    let outcome = 'transport'
    try {
      const result = await fetchCards(url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
        body: JSON.stringify({
          model,
          stream: false,
          messages: [{ role: 'system', content: instructions }, { role: 'user', content: JSON.stringify(input) }],
          response_format: { type: 'json_object' }
        })
      })
      if (!result.ok) {
        outcome = 'http_' + result.status
        if (result.status === 429 || result.status >= 500) continue
        break
      }
      outcome = 'invalid_response'
      const body = await result.json()
      const cards = decode(JSON.parse(body.choices[0].message.content))
      if (!cards.length) break
      outcome = 'valid_' + cards.length
      return cards
    } catch (error) {
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        outcome = 'timeout'
      } else if (outcome === 'invalid_response') {
        break
      }
    } finally {
      logger.info(`flashcard_ai model=${model} ms=${Date.now() - started} outcome=${outcome}`)
    }
  }
  throw new ApiError(503, 'AI chưa trả về thẻ hợp lệ. Bạn có thể thử lại sau.')
}
