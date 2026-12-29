import { createHash } from 'node:crypto'
import Redis from 'ioredis'

let redis: Redis | null = null
const local = new Map<string, { value: string; expires: number }>()

function client() {
  if (redis) return redis
  if (!process.env.REDIS_URL || process.env.NODE_ENV === 'test') return null
  try {
    redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: null, lazyConnect: true, connectTimeout: 2000 })
    void redis.connect().catch(() => {
      redis = null
    })
    return redis
  } catch {
    return null
  }
}

export function cacheKey(ministryId: string, query: string) {
  const norm = query.trim().toLowerCase().replace(/\s+/g, ' ')
  return `ai:cache:qa:${ministryId}:${createHash('sha256').update(norm).digest('hex').slice(0, 24)}`
}

export async function getCachedAnswer(ministryId: string, query: string) {
  const key = cacheKey(ministryId, query)
  const r = client()
  if (r) {
    try {
      const raw = await r.get(key)
      if (raw) return JSON.parse(raw) as { text: string; citations: unknown[]; model: string }
    } catch {
      /* ignore */
    }
  }
  const hit = local.get(key)
  if (hit && hit.expires > Date.now()) return JSON.parse(hit.value) as { text: string; citations: unknown[]; model: string }
  return null
}

export async function setCachedAnswer(
  ministryId: string,
  query: string,
  payload: { text: string; citations: unknown[]; model: string },
  ttlSec = 86400,
) {
  const key = cacheKey(ministryId, query)
  const value = JSON.stringify(payload)
  const r = client()
  if (r) {
    try {
      await r.set(key, value, 'EX', ttlSec)
      return
    } catch {
      /* ignore */
    }
  }
  local.set(key, { value, expires: Date.now() + ttlSec * 1000 })
}
