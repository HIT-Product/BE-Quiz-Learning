import ApiError from '../utils/ApiError.js'
import catchAsync from '../utils/catchAsync.js'

export default function verifyTurnstile(action) {
  return catchAsync(async (req, _res, next) => {
    const secret = process.env.TURNSTILE_SECRET_KEY?.trim()
    if (!secret) return next()

    const token = req.get('X-Turnstile-Token')
    if (!token || token.length > 2048) {
      throw new ApiError(403, 'Hãy hoàn tất bước xác minh chống bot.')
    }

    let verification
    try {
      const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        body: new URLSearchParams({ secret, response: token }),
        signal: AbortSignal.timeout(5000)
      })
      if (!response.ok) throw new Error('Siteverify unavailable')
      verification = await response.json()
    } catch {
      throw new ApiError(503, 'Dịch vụ xác minh đang gián đoạn. Vui lòng thử lại.')
    }

    const hostnames = (process.env.TURNSTILE_HOSTNAMES || '').split(',').map(value => value.trim()).filter(Boolean)
    // Siteverify omits the action when called with the public test keys.
    const localTest = process.env.TURNSTILE_LOCAL_TEST === 'true' &&
      /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/?$/.test(process.env.CLIENT_URL || '') &&
      secret === '1x0000000000000000000000000000000AA' &&
      verification?.metadata?.result_with_testing_key === true
    if (!verification?.success || (!localTest && verification.action !== action) ||
        (hostnames.length && !hostnames.includes(verification.hostname))) {
      throw new ApiError(403, 'Xác minh chống bot không hợp lệ. Vui lòng thử lại.')
    }
    next()
  })
}
