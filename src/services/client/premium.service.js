import { randomBytes, createHash } from 'node:crypto'
import mongoose from 'mongoose'
import { userModel } from '../../models/index.js'
import { ApiError } from '../../utils/index.js'

const dayMs = 86_400_000
const vietnamOffset = 7 * 3_600_000
const localDay = (now) => new Date(now.getTime() + vietnamOffset).toISOString().slice(0, 10)
const hash = (code) => createHash('sha256').update(code.toUpperCase()).digest('hex')
const planFields = 'premiumUntil premiumDailyLimit premiumCardLimit premiumImageLimit aiUsage'
export const MAX_OCR_IMAGES = 25

const codeModel = mongoose.model('PremiumCode', new mongoose.Schema({
  digest: { type: String, required: true, unique: true },
  durationDays: { type: Number, required: true },
  expiresAt: { type: Date, required: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, required: true },
  claimedBy: mongoose.Schema.Types.ObjectId,
  maxUses: Number,
  redeemedBy: { type: [mongoose.Schema.Types.ObjectId], default: undefined }
}, { timestamps: true }))

export function premiumStatus(user, now = new Date()) {
  const premium = user.premiumUntil > now
  const dailyLimit = premium ? user.premiumDailyLimit ?? 10 : 3
  const cardLimit = premium ? user.premiumCardLimit ?? 50 : 20
  const imageLimit = premium ? user.premiumImageLimit ?? 20 : 5
  const day = localDay(now)
  const used = user.aiUsage?.day === day ? user.aiUsage.count : 0
  const resetsAt = new Date(Date.parse(day) + dayMs - vietnamOffset)
  return { premium, premiumUntil: premium ? user.premiumUntil : null, dailyLimit, cardLimit, imageLimit,
    remaining: Math.max(0, dailyLimit - used), resetsAt }
}

export async function getPremiumStatus(userId) {
  const user = await userModel.findOne({ _id: userId, bannedAt: null })
    .select(planFields).lean()
  if (!user) throw new ApiError(403, 'Tài khoản không khả dụng.')
  return premiumStatus(user)
}

export async function useFlashcardAi(userId, count, run) {
  const now = new Date()
  const day = localDay(now)
  const user = await userModel.findOne({ _id: userId, bannedAt: null })
    .select(planFields).lean()
  if (!user) throw new ApiError(403, 'Tài khoản không khả dụng.')
  const limits = premiumStatus(user, now)
  const { dailyLimit, cardLimit } = limits
  if (count > cardLimit) throw new ApiError(400, `Gói hiện tại cho phép tối đa ${cardLimit} thẻ mỗi lượt.`)

  const previousDay = { $ifNull: ['$aiUsage.day', ''] }
  const used = { $cond: [{ $eq: [previousDay, day] }, '$aiUsage.count', 0] }
  const reserved = await userModel.updateOne({
    _id: userId,
    bannedAt: null,
    premiumUntil: user.premiumUntil ?? null,
    premiumDailyLimit: user.premiumDailyLimit ?? null,
    premiumCardLimit: user.premiumCardLimit ?? null,
    premiumImageLimit: user.premiumImageLimit ?? null,
    $expr: { $and: [{ $lte: [previousDay, day] }, { $lt: [used, dailyLimit] }] }
  }, [{ $set: { aiUsage: { day, count: { $add: [used, 1] } } } }], {
    timestamps: false, updatePipeline: true
  })
  if (!reserved.matchedCount) {
    throw new ApiError(429, 'Đã hết lượt AI hôm nay hoặc hạn mức vừa thay đổi. Hãy tải lại để xem số lượt còn lại.')
  }
  try {
    return await run(limits)
  } catch (error) {
    await userModel.updateOne({ _id: userId, 'aiUsage.day': day, 'aiUsage.count': { $gt: 0 } },
      { $inc: { 'aiUsage.count': -1 } }, { timestamps: false })
    throw error
  }
}

export async function createPremiumCode(createdBy, { durationDays, validDays, maxUses = 1 }) {
  const code = randomBytes(18).toString('hex').toUpperCase()
  const expiresAt = new Date(Date.now() + validDays * dayMs)
  await codeModel.create({ digest: hash(code), createdBy, expiresAt, durationDays, maxUses })
  return { code, durationDays, expiresAt, maxUses }
}

function extendPremium(days, now) {
  return { $add: [{ $max: [{ $ifNull: ['$premiumUntil', now] }, now] }, days * dayMs] }
}

export async function redeemPremiumCode(userId, rawCode) {
  const now = new Date()
  const claimant = new mongoose.Types.ObjectId(userId)
  const firstClaimant = { $ifNull: ['$claimedBy', null] }
  const claimants = {
    $ifNull: ['$redeemedBy', { $cond: [{ $ne: [firstClaimant, null] }, ['$claimedBy'], []] }]
  }
  const code = await codeModel.findOneAndUpdate({
    digest: hash(rawCode),
    $or: [
      { claimedBy: claimant },
      { redeemedBy: claimant },
      { expiresAt: { $gt: now }, $expr: { $lt: [{ $size: claimants }, { $ifNull: ['$maxUses', 1] }] } }
    ]
  }, [{ $set: {
    claimedBy: { $ifNull: ['$claimedBy', claimant] },
    redeemedBy: { $setUnion: [claimants, [claimant]] }
  } }], { returnDocument: 'after', updatePipeline: true })
  if (!code) throw new ApiError(400, 'Mã không hợp lệ, đã hết hạn hoặc đã hết lượt sử dụng.')

  // A retry after claiming the code can finish the grant without extending it twice.
  await userModel.updateOne({ _id: claimant, bannedAt: null, redeemedPremiumCodes: { $ne: code._id } }, [
    { $set: {
      premiumUntil: extendPremium(code.durationDays, now),
      redeemedPremiumCodes: { $concatArrays: [{ $ifNull: ['$redeemedPremiumCodes', []] }, [code._id]] }
    } }
  ], { updatePipeline: true })
  return getPremiumStatus(userId)
}

export async function updatePremium(userId, { durationDays, dailyLimit, cardLimit, imageLimit }) {
  const fields = {}
  if (durationDays !== undefined) fields.premiumUntil = extendPremium(durationDays, new Date())
  if (dailyLimit !== undefined) fields.premiumDailyLimit = dailyLimit
  if (cardLimit !== undefined) fields.premiumCardLimit = cardLimit
  if (imageLimit !== undefined) fields.premiumImageLimit = imageLimit
  const user = await userModel.findByIdAndUpdate(userId, [{ $set: fields }], { new: true, updatePipeline: true })
  if (!user) throw new ApiError(404, 'Không tìm thấy tài khoản.')
  return premiumStatus(user)
}
