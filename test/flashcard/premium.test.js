import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import mongoose from 'mongoose'
import { userModel } from '../../src/models/index.js'
import {
  createPremiumCode, getPremiumStatus, premiumStatus, redeemPremiumCode, updatePremium, useFlashcardAi
} from '../../src/services/client/premium.service.js'

test('applies limits by plan, uses Vietnam midnight and keeps usage after Premium expires', () => {
  const beforeMidnight = new Date('2026-12-08T16:59:00.000Z')
  const afterMidnight = new Date('2026-12-08T17:00:00.000Z')
  const user = {
    premiumUntil: afterMidnight, premiumDailyLimit: 18, premiumCardLimit: 75,
    aiUsage: { day: '2026-12-08', count: 8 }
  }
  const custom = premiumStatus(user, beforeMidnight)
  assert.deepEqual([custom.dailyLimit, custom.cardLimit, custom.remaining], [18, 75, 10])
  assert.equal(custom.resetsAt.toISOString(), afterMidnight.toISOString())

  const standard = premiumStatus({ premiumUntil: afterMidnight }, beforeMidnight)
  assert.deepEqual([standard.dailyLimit, standard.cardLimit], [10, 50])

  const expired = premiumStatus(user, afterMidnight)
  assert.deepEqual([expired.dailyLimit, expired.cardLimit, expired.remaining], [5, 20, 5])
  const expiredSameDay = premiumStatus({ ...user, premiumUntil: beforeMidnight }, beforeMidnight)
  assert.equal(expiredSameDay.remaining, 0)
})

const uri = process.env.PUBLIC_STUDY_TEST_MONGO_URI
test('serializes concurrent AI requests and redeems a code at most once', { skip: !uri }, async (t) => {
  assert.match(new URL(uri).pathname, /_test$/)
  await mongoose.connect(uri)
  const codes = mongoose.model('PremiumCode')
  const users = []
  t.after(async () => {
    const ids = users.map(({ _id }) => _id)
    await Promise.all([userModel.deleteMany({ _id: { $in: ids } }), codes.deleteMany({ createdBy: { $in: ids } })])
    await mongoose.disconnect()
  })
  await codes.init()
  for (let index = 0; index < 2; index++) {
    users.push(await userModel.create({ email: `${randomUUID()}@example.test`, passwordHash: 'test', displayName: 'Test' }))
  }
  const [first, second] = users.map(({ id }) => id)
  await assert.rejects(useFlashcardAi(first, 21, async () => assert.fail('Called the provider')), { statusCode: 400 })
  await assert.rejects(useFlashcardAi(first, 20, async () => { throw new Error('failed') }), /failed/)
  assert.equal((await getPremiumStatus(first)).remaining, 5)

  const uses = await Promise.allSettled(Array.from({ length: 8 }, () => useFlashcardAi(first, 20, async () => true)))
  assert.equal(uses.filter(({ status }) => status === 'fulfilled').length, 5)
  assert.ok(uses.filter(({ status }) => status === 'rejected').every(({ reason }) => reason.statusCode === 429))

  const { code } = await createPremiumCode(first, { durationDays: 7, validDays: 1 })
  const [granted] = await Promise.all([redeemPremiumCode(first, code), redeemPremiumCode(first, code)])
  const retry = await redeemPremiumCode(first, code)
  assert.equal(+retry.premiumUntil, +granted.premiumUntil)
  assert.equal(retry.remaining, 5)
  await assert.rejects(redeemPremiumCode(second, code), { statusCode: 400 })
  const custom = await updatePremium(first, { durationDays: 2, dailyLimit: 20, cardLimit: 75 })
  assert.equal(+custom.premiumUntil - +retry.premiumUntil, 2 * 86_400_000)
  assert.deepEqual([custom.remaining, custom.cardLimit], [15, 75])
})
