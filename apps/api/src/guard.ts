import type { FastifyReply, FastifyRequest } from 'fastify'
import { hasPermission, withinScope, type AuthUser, type Permission } from '@somgov/shared'
import { HttpError } from './http'

export function toAuthUser(doc: Record<string, any>): AuthUser {
  return {
    id: String(doc._id),
    name: doc.name,
    email: doc.email,
    role: doc.role,
    districts: doc.districts ?? [],
    checkpointIds: doc.checkpointIds ?? [],
    ministryIds: doc.ministryIds ?? [],
    disabled: Boolean(doc.disabled),
  }
}

export function requireUser() {
  return authenticate(null)
}

export function requirePermission(permission: Permission) {
  return authenticate(permission)
}

function authenticate(permission: Permission | null) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const header = req.headers.authorization
    if (!header?.startsWith('Bearer ')) {
      return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Sign in required' } })
    }
    try {
      await req.jwtVerify()
    } catch {
      return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Session expired' } })
    }
    const payload = req.user as { sub: string; mfa?: boolean; sv?: number }
    if (payload.mfa) {
      return reply.code(401).send({ error: { code: 'MFA_REQUIRED', message: 'Finish verification' } })
    }
    const doc = await req.server.db.collection('users').findOne({ _id: payload.sub })
    if (!doc || doc.disabled || (doc.sessionVersion ?? 0) !== (payload.sv ?? 0)) {
      return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Account disabled' } })
    }
    const user = toAuthUser(doc)
    if (permission && !hasPermission(user.role, permission)) {
      return reply.code(403).send({ error: { code: 'FORBIDDEN', message: 'You do not have access to this.' } })
    }
    req.authUser = user
  }
}

export function assertScope(
  user: AuthUser,
  resource: { district?: string | null; checkpointId?: string | null; ministryId?: string | null },
) {
  if (!withinScope(user, resource)) throw new HttpError(403, 'Outside your assigned area.', 'FORBIDDEN')
}
