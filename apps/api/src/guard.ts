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

/**
 * Officers with a one-page job may only call what that page needs, whatever their permissions
 * would otherwise cover. Keyed by role, as "METHOD route". Video bytes are served by the media
 * route, which checks camera:view itself.
 */
const SESSION_ROUTES = ['GET /auth/me', 'POST /auth/logout', 'POST /auth/mfa/setup', 'POST /auth/mfa/confirm']
const ONE_PAGE_ROUTES: Partial<Record<AuthUser['role'], Set<string>>> = {
  TRAFFIC_USER: new Set([...SESSION_ROUTES, 'GET /vision/processed', 'GET /vision/scenes/:id/tracks']),
  CHECKPOINT_USER: new Set([
    ...SESSION_ROUTES,
    'GET /checkpoints',
    'GET /checkpoints/:id/workspace',
    'GET /checkpoints/:id/tax-due',
    'GET /cameras/:id/traffic-events',
    'GET /vehicles/lookup',
    'GET /vehicles/:id/photo',
    'POST /live/plate-ocr',
  ]),
}

export function requireUser() {
  return authenticate(null)
}

export function requirePermission(permission: Permission, options?: { cacheUserMs?: number }) {
  return authenticate(permission, options?.cacheUserMs)
}

/**
 * cacheUserMs is for high-frequency reads only: the account lookup is a database round trip, so
 * disabling or signing out a user takes up to that long to apply on such a route.
 */
function authenticate(permission: Permission | null, cacheUserMs = 0) {
  const recent = new Map<string, { doc: Record<string, any>; until: number }>()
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
    const key = `${payload.sub}:${payload.sv ?? 0}`
    const cached = cacheUserMs ? recent.get(key) : undefined
    const doc =
      cached && cached.until > Date.now() ? cached.doc : await req.server.db.collection('users').findOne({ _id: payload.sub })
    if (!doc || doc.disabled || (doc.sessionVersion ?? 0) !== (payload.sv ?? 0)) {
      return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Account disabled' } })
    }
    if (cacheUserMs && !(cached && cached.until > Date.now())) recent.set(key, { doc, until: Date.now() + cacheUserMs })
    const user = toAuthUser(doc)
    if (permission && !hasPermission(user.role, permission)) {
      return reply.code(403).send({ error: { code: 'FORBIDDEN', message: 'You do not have access to this.' } })
    }
    const allowed = ONE_PAGE_ROUTES[user.role]
    // HEAD is the same read as GET.
    if (allowed && !allowed.has(`${req.method === 'HEAD' ? 'GET' : req.method} ${req.routeOptions.url}`)) {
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
