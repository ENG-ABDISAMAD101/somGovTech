import { randomUUID } from 'node:crypto'
import type { Db } from 'mongodb'
import { hashPassword, verifyPassword } from './password'

/**
 * Keep the operator's sign-in the same as ADMIN_EMAIL / ADMIN_PASSWORD in .env.
 * Creates the account if it is missing. Other accounts are not touched.
 */
export async function syncAdminAccount(db: Db) {
  const email = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase()
  const password = String(process.env.ADMIN_PASSWORD || '')
  if (!email || !password) return
  if (password.length < 8) throw new Error('ADMIN_PASSWORD must be at least 8 characters')

  const users = db.collection('users')
  const existing = await users.findOne({ email })
  if (!existing) {
    await users.insertOne({
      _id: `user-${randomUUID()}` as never,
      name: process.env.ADMIN_NAME || 'Administrator',
      email,
      role: 'SUPER_ADMIN',
      districts: [],
      checkpointIds: [],
      ministryIds: [],
      passwordHash: await hashPassword(password),
      disabled: false,
      mfaEnabled: false,
      mfaSecret: null,
      sessionVersion: 0,
      loginHistory: [],
      createdAt: new Date().toISOString(),
    })
    return
  }
  if (await verifyPassword(password, existing.passwordHash)) return
  // A changed password signs out sessions opened with the old one.
  await users.updateOne(
    { _id: existing._id },
    { $set: { passwordHash: await hashPassword(password) }, $inc: { sessionVersion: 1 } },
  )
}
