import { createHash, randomBytes } from 'node:crypto'
import mongoose from 'mongoose'
import { StatusCodes } from 'http-status-codes'
import { DECK_VISIBILITY } from '../constants/index.js'
import { deckModel } from '../models/index.js'
import guestStudyModel from '../models/guestStudy.model.js'
import { ApiError, catchAsync, refreshCookieOptions } from '../utils/index.js'
import { guestStudy } from '../utils/guestStudy.js'
import authMiddleware from './auth.middleware.js'
import rateLimitMiddleware from './rateLimit.middleware.js'

const cookieName = 'guest_study'
const duration = 24 * 60 * 60 * 1000
const cookieOptions = { ...refreshCookieOptions, path: '/', maxAge: duration }
const hashSecret = (secret) => createHash('sha256').update(secret).digest('hex')
const limitNewGuest = rateLimitMiddleware({ keyPrefix: 'guest-study:create', max: 60, windowSec: 3600 })

export const guestCookieFilter = (req) => {
  const secret = req.cookies?.[cookieName]
  if (typeof secret !== 'string' || !/^[a-f0-9]{64}$/.test(secret)) return null
  return { secret: hashSecret(secret), expiresAt: { $gt: new Date() } }
}

export const clearGuestCookie = (res) => {
  const { maxAge, ...options } = cookieOptions
  res.clearCookie(cookieName, options)
}

const resolveStudyActor = (allowPeek) => catchAsync(async (req, res, next) => {
  res.set('Cache-Control', 'private, no-store')
  if (req.headers.authorization) return authMiddleware(req, res, next)
  if (!mongoose.isObjectIdOrHexString(req.params.deckId) ||
      !await deckModel.exists({ _id: req.params.deckId, visibility: DECK_VISIBILITY.PUBLIC })) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Bộ thẻ không còn công khai hoặc không tồn tại.')
  }

  const filter = guestCookieFilter(req)
  const guest = filter && await guestStudyModel.findOne({ ...filter, claimedBy: null })
  if (!guest && allowPeek && req.method === 'GET' &&
      ['/', '/deck'].includes(req.path) && req.query.peek === '1') {
    req.studyPeek = true
    req.user = { _id: new mongoose.Types.ObjectId() }
    return next()
  }
  if (!guest) {
    return limitNewGuest(req, res, async (error) => {
      if (error) return next(error)
      try {
        const secret = randomBytes(32).toString('hex')
        const created = await guestStudyModel.create({
          secret: hashSecret(secret),
          expiresAt: new Date(Date.now() + duration)
        })
        res.cookie(cookieName, secret, cookieOptions)
        req.user = { _id: created._id }
        guestStudy.run(created, next)
      } catch (failure) {
        next(failure)
      }
    })
  }
  req.user = { _id: guest._id }
  guestStudy.run(guest, next)
})

export const peekStudyActor = resolveStudyActor(true)
export default resolveStudyActor(false)
