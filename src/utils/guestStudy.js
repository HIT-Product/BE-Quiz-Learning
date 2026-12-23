import { AsyncLocalStorage } from 'node:async_hooks'

export const guestStudy = new AsyncLocalStorage()

export function guestStudyExpiry(schema) {
  schema.add({ guestExpiresAt: { type: Date, expires: 0 } })
  schema.pre('save', function () {
    const guest = guestStudy.getStore()
    if (guest && this.isNew) this.guestExpiresAt = guest.expiresAt
  })
  schema.pre(['updateOne', 'findOneAndUpdate'], function () {
    const guest = guestStudy.getStore()
    if (guest && this.getOptions().upsert && !Array.isArray(this.getUpdate())) {
      this.set({ guestExpiresAt: guest.expiresAt })
    }
  })
}
