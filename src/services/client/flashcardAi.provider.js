import { redisClient } from '../../configs/redis.config.js'
import { ApiError, logger } from '../../utils/index.js'
import { setTimeout as delay } from 'node:timers/promises'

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
const isMuse = (model) => /^(?:meta\.)?muse(?:-|$)/i.test(model)
export const learningPathConcurrency = () => getConfig().models.some(isMuse) ? 1 : 2

function parseModelJson(content) {
  const text = content.trim()
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  return JSON.parse(fenced ? fenced[1] : text)
}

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

export function requestCards(instructions, input, decode, fetchCards = fetch) {
  return requestStructured(instructions, input, decode, { fetchResult: fetchCards })
}

export async function requestStructured(instructions, input, decode, {
  fetchResult = fetch, imageUrl, learningPath = false, signal,
  errorMessage = 'AI chưa trả về thẻ hợp lệ. Bạn có thể thử lại sau.'
} = {}) {
  const { enabled, url, key, models } = getConfig()
  if (!enabled) throw new ApiError(503, 'Tạo thẻ bằng AI hiện chưa khả dụng.')

  const visionModel = process.env.FLASHCARD_AI_VISION_MODEL?.trim()
  const text = JSON.stringify(input)
  const content = imageUrl ? [{ type: 'text', text }, { type: 'image_url', image_url: { url: imageUrl } }] : text
  let lastOutcome
  const routes = imageUrl && visionModel ? [visionModel] : models
  const retryMuse = learningPath && !imageUrl && routes.length === 1 && isMuse(routes[0])
  const attempts = retryMuse ? [routes[0], routes[0]] : routes
  for (const [index, model] of attempts.entries()) {
    if (index && retryMuse) await delay(lastOutcome === 'invalid_response' ? 1000 : 7000)
    if (signal?.aborted) break
    const timeoutMs = (learningPath || imageUrl) && isMuse(model) ? 90000
      : learningPath || imageUrl || input.count > 20 ? 45000 : 20000
    await enforceDailyBudget()
    const started = Date.now()
    let outcome = 'transport'
    try {
      const timeout = AbortSignal.timeout(timeoutMs)
      const result = await fetchResult(url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        redirect: 'error',
        body: JSON.stringify({
          model,
          stream: false,
          messages: [{ role: 'system', content: instructions }, { role: 'user', content }],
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
      const choice = body.choices[0]
      const resultData = decode(learningPath ? parseModelJson(choice.message.content) : JSON.parse(choice.message.content),
        choice.finish_reason)
      if (!resultData || (Array.isArray(resultData) && !resultData.length)) {
        if (learningPath) continue
        break
      }
      outcome = 'valid'
      return resultData
    } catch (error) {
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        outcome = 'timeout'
      } else if (outcome === 'invalid_response' && !learningPath) {
        break
      }
    } finally {
      lastOutcome = outcome
      logger.info(`flashcard_ai model=${model} ms=${Date.now() - started} outcome=${outcome}`)
    }
  }
  if (learningPath && ['timeout', 'transport'].includes(lastOutcome)) {
    throw new ApiError(503, 'Kết nối tới dịch vụ AI bị gián đoạn. Hãy gửi lại yêu cầu tạo lộ trình.')
  }
  if (imageUrl && ['timeout', 'transport'].includes(lastOutcome)) {
    throw new ApiError(503, 'Kết nối tới dịch vụ đọc ảnh bị gián đoạn. Hãy thử lại ảnh này.')
  }
  throw new ApiError(503, errorMessage)
}
