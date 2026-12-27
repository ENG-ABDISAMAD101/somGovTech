import type { FastifyInstance } from 'fastify'
import { Secret, TOTP } from 'otpauth'
import QRCode from 'qrcode'
import { loginSchema, mfaSchema } from '@somgov/shared'
import { audit, writeAudit } from '../audit'
import { toAuthUser } from '../guard'
import { HttpError, parse } from '../http'
import { verifyPassword } from '../password'

function totp(email: string, secret: string) {
  return new TOTP({
    issuer: 'SOMGOV',
    label: email,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(secret),
  })
}

export async function registerAuth(app: FastifyInstance) {
  app.post('/auth/login', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const body = parse(loginSchema, req.body)
    const doc = await app.db.collection('users').findOne({ email: body.email.toLowerCase() })
    const valid = doc ? await verifyPassword(body.password, doc.passwordHash) : false
    if (!doc || !valid || doc.disabled) {
      if (doc) {
        await app.db.collection<{ _id: string; loginHistory: unknown[]; checkpointIds: string[] }>('users').updateOne(
          { _id: doc._id },
          { $push: { loginHistory: { $each: [{ at: new Date().toISOString(), ip: req.ip, success: false }], $slice: -20 } } },
        )
      }
      throw new HttpError(401, 'Email or password is wrong.', 'UNAUTHORIZED')
    }
    await app.db.collection<{ _id: string; loginHistory: unknown[]; checkpointIds: string[] }>('users').updateOne(
      { _id: doc._id },
      { $push: { loginHistory: { $each: [{ at: new Date().toISOString(), ip: req.ip, success: true }], $slice: -20 } } },
    )
    if (doc.mfaEnabled) {
      const mfaToken = await app.jwt.sign({ sub: doc._id, mfa: true, sv: doc.sessionVersion ?? 0 }, { expiresIn: '5m' })
      return { mfaRequired: true, mfaToken }
    }
    await writeAudit(app.db, { id: doc._id, role: doc.role }, { action: 'auth:login', resource: 'user', resourceId: doc._id }, req.ip)
    return tokens(app, doc)
  })

  app.post('/auth/mfa/verify', async (req) => {
    const body = parse(mfaSchema, req.body)
    let payload: { sub: string; mfa?: boolean }
    try {
      payload = app.jwt.verify(body.mfaToken) as { sub: string; mfa?: boolean }
    } catch {
      throw new HttpError(401, 'Verification expired.', 'UNAUTHORIZED')
    }
    if (!payload.mfa) throw new HttpError(401, 'Verification expired.', 'UNAUTHORIZED')
    const doc = await app.db.collection('users').findOne({ _id: payload.sub })
    if (!doc?.mfaSecret) throw new HttpError(401, 'MFA is not enabled.', 'UNAUTHORIZED')
    const delta = totp(doc.email, doc.mfaSecret).validate({ token: body.code, window: 1 })
    if (delta === null) throw new HttpError(401, 'That code is not valid.', 'UNAUTHORIZED')
    return tokens(app, doc)
  })

  app.post('/auth/mfa/setup', { preHandler: app.requireUser }, async (req) => {
    const secret = new Secret({ size: 20 }).base32
    await app.db.collection('users').updateOne({ _id: req.authUser!.id }, { $set: { mfaTempSecret: secret } })
    const uri = totp(req.authUser!.email, secret).toString()
    return { secret, uri, qrDataUrl: await QRCode.toDataURL(uri) }
  })

  app.post('/auth/mfa/confirm', { preHandler: app.requireUser }, async (req) => {
    const code = String((req.body as { code?: string })?.code ?? '')
    const doc = await app.db.collection('users').findOne({ _id: req.authUser!.id })
    if (!doc?.mfaTempSecret) throw new HttpError(400, 'Start MFA setup first.', 'VALIDATION')
    const delta = totp(doc.email, doc.mfaTempSecret).validate({ token: code, window: 1 })
    if (delta === null) throw new HttpError(401, 'That code is not valid.', 'UNAUTHORIZED')
    await app.db.collection('users').updateOne(
      { _id: doc._id },
      { $set: { mfaEnabled: true, mfaSecret: doc.mfaTempSecret, mfaTempSecret: null } },
    )
    await audit(req, { action: 'auth:mfa', resource: 'user', resourceId: doc._id })
    return { mfaEnabled: true }
  })

  app.post('/auth/logout', { preHandler: app.requireUser }, async (req) => {
    await app.db.collection('users').updateOne({ _id: req.authUser!.id }, { $inc: { sessionVersion: 1 } })
    await audit(req, { action: 'auth:logout', resource: 'user', resourceId: req.authUser!.id })
    return { ok: true }
  })

  app.get('/auth/me', { preHandler: app.requireUser }, async (req) => {
    const doc = await app.db.collection('users').findOne({ _id: req.authUser!.id })
    return {
      id: doc?._id,
      name: doc?.name,
      email: doc?.email,
      role: doc?.role,
      districts: doc?.districts ?? [],
      checkpointIds: doc?.checkpointIds ?? [],
      ministryIds: doc?.ministryIds ?? [],
      mfaEnabled: Boolean(doc?.mfaEnabled),
    }
  })
}

async function tokens(app: FastifyInstance, doc: Record<string, any>) {
  const sv = doc.sessionVersion ?? 0
  const accessToken = await app.jwt.sign({ sub: doc._id, role: doc.role, sv }, { expiresIn: process.env.JWT_ACCESS_TTL || '8h' })
  const refreshToken = await app.jwt.sign({ sub: doc._id, role: doc.role, sv, refresh: true }, { expiresIn: process.env.JWT_REFRESH_TTL || '7d' })
  return { accessToken, refreshToken, user: toAuthUser(doc) }
}

export async function registerRefresh(app: FastifyInstance) {
  app.post('/auth/refresh', async (req) => {
    const token = String((req.body as { refreshToken?: string })?.refreshToken ?? '')
    let payload: { sub: string; refresh?: boolean; sv?: number; mfa?: boolean }
    try {
      payload = app.jwt.verify(token) as typeof payload
    } catch {
      throw new HttpError(401, 'Session expired.', 'UNAUTHORIZED')
    }
    if (!payload.refresh || payload.mfa) throw new HttpError(401, 'Session expired.', 'UNAUTHORIZED')
    const doc = await app.db.collection('users').findOne({ _id: payload.sub })
    if (!doc || doc.disabled || (doc.sessionVersion ?? 0) !== (payload.sv ?? 0)) {
      throw new HttpError(401, 'Session expired.', 'UNAUTHORIZED')
    }
    return tokens(app, doc)
  })
}
