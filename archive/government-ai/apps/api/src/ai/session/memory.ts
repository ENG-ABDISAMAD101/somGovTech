import Redis from 'ioredis'

type Turn = { role: 'user' | 'assistant'; text: string; at: string }

let redis: Redis | null = null
const memory = new Map<string, { turns: Turn[]; language?: string; expires: number }>()

function client() {
  if (redis) return redis
  if (!process.env.REDIS_URL || process.env.NODE_ENV === 'test') return null
  try {
    redis = new Redis(process.env.REDIS_URL, {
      maxRetriesPerRequest: null,
      lazyConnect: true,
      connectTimeout: 2000,
    })
    void redis.connect().catch(() => {
      redis = null
    })
    return redis
  } catch {
    return null
  }
}

const TTL_SEC = 60 * 60 * 24

export async function getSessionMemory(conversationId: string) {
  const key = `ai:session:${conversationId}`
  const r = client()
  if (r) {
    try {
      const raw = await r.get(key)
      if (raw) return JSON.parse(raw) as { turns: Turn[]; language?: string; summary?: string }
    } catch {
      /* fall through */
    }
  }
  const local = memory.get(key)
  if (local && local.expires > Date.now()) return { turns: local.turns, language: local.language }
  return { turns: [] as Turn[], language: undefined as string | undefined, summary: undefined as string | undefined }
}

export async function appendSessionMemory(
  conversationId: string,
  turns: Turn[],
  language?: string,
) {
  const key = `ai:session:${conversationId}`
  const prev = await getSessionMemory(conversationId)
  const next = {
    turns: [...prev.turns, ...turns].slice(-12),
    language: language ?? prev.language,
    summary: prev.summary,
  }
  const r = client()
  if (r) {
    try {
      await r.set(key, JSON.stringify(next), 'EX', TTL_SEC)
      return next
    } catch {
      /* fall through */
    }
  }
  memory.set(key, { ...next, expires: Date.now() + TTL_SEC * 1000 })
  return next
}

export async function setLanguagePref(conversationId: string, language: string) {
  const prev = await getSessionMemory(conversationId)
  await appendSessionMemory(conversationId, [], language)
  return { ...prev, language }
}
