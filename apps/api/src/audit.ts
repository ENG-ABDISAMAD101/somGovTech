import { randomUUID } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import type { Db } from 'mongodb'

export async function writeAudit(
  db: Db,
  actor: { id: string; role: string },
  entry: {
    action: string
    resource: string
    resourceId?: string | null
    before?: unknown
    after?: unknown
    meta?: unknown
  },
  ip = '',
) {
  await db.collection('auditLogs').insertOne({
    _id: randomUUID(),
    actorId: actor.id,
    actorRole: actor.role,
    action: entry.action,
    resource: entry.resource,
    resourceId: entry.resourceId ?? null,
    before: entry.before ?? null,
    after: entry.after ?? null,
    ip,
    at: new Date().toISOString(),
    meta: entry.meta ?? null,
  })
}

export async function audit(
  req: FastifyRequest,
  entry: {
    action: string
    resource: string
    resourceId?: string | null
    before?: unknown
    after?: unknown
    meta?: unknown
  },
) {
  const user = req.authUser
  try {
    await writeAudit(
      req.server.db,
      { id: user?.id ?? 'anonymous', role: user?.role ?? 'anonymous' },
      entry,
      req.ip,
    )
  } catch (error) {
    // Never fail live OCR / lookups because Atlas audit insert timed out
    req.log?.warn(
      { err: error, action: entry.action, resource: entry.resource },
      'audit write failed',
    )
  }
}
