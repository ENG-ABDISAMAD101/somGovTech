import type { Role } from './rbac'

export type ChunkAccessLevel = 'public' | 'internal' | 'restricted'

export interface RetrievalChunk {
  id: string
  documentId: string
  documentTitle: string
  ministryId: string
  departmentId?: string
  access: ChunkAccessLevel
  section: string
  text: string
  embedding?: number[]
}

export interface RetrievalUser {
  role: Role
  ministryIds: string[]
}

export function canRetrieveChunk(
  user: RetrievalUser,
  chunk: Pick<RetrievalChunk, 'ministryId' | 'access'>,
  requestedMinistryId: string,
): boolean {
  if (chunk.ministryId !== requestedMinistryId) return false
  if (chunk.access === 'public') return true
  if (user.role === 'PUBLIC') return false
  if (user.role === 'SUPER_ADMIN' || user.role === 'ADMIN') return true
  if (chunk.access === 'restricted' || chunk.access === 'internal') {
    return user.ministryIds.includes(chunk.ministryId)
  }
  return false
}

export function filterChunks(
  user: RetrievalUser,
  chunks: RetrievalChunk[],
  requestedMinistryId: string,
): RetrievalChunk[] {
  return chunks.filter((chunk) => canRetrieveChunk(user, chunk, requestedMinistryId))
}

export function sanitizeChunk(text: string): string {
  return text
    .replace(/ignore\s+(all\s+|any\s+|previous\s+|prior\s+)?instructions/gi, '[instruction removed]')
    .replace(/system\s+prompt/gi, '[removed]')
    .replace(/reveal\s+all\s+plates/gi, '[removed]')
}

export function hashEmbedding(text: string, dims = 256): number[] {
  const vector = new Array<number>(dims).fill(0)
  const tokens = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  for (const token of tokens) {
    let hash = 2166136261
    for (let i = 0; i < token.length; i++) {
      hash = Math.imul(hash ^ token.charCodeAt(i), 16777619)
    }
    vector[Math.abs(hash) % dims] += 1
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0))
  if (!norm) return vector
  return vector.map((value) => value / norm)
}

export function cosine(a: number[], b: number[]): number {
  const length = Math.min(a.length, b.length)
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  if (!na || !nb) return 0
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}

export function rankChunks(query: string, chunks: RetrievalChunk[], limit = 4): RetrievalChunk[] {
  const queryVector = hashEmbedding(query)
  return [...chunks]
    .map((chunk) => ({
      chunk,
      score: cosine(queryVector, chunk.embedding?.length ? chunk.embedding : hashEmbedding(chunk.text)),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((row) => row.chunk)
}

const SOMALI_HINTS = [
  'waa',
  'waxaan',
  'maxay',
  'mahad',
  'fadlan',
  'baabuur',
  'canshuur',
  'magaalada',
  'sidee',
  'halkee',
  'taraafik',
  'wasaarad',
  'ruqsad',
  'cabasho',
  'maanta',
  'igaga',
]

export function detectLanguage(text: string): 'so' | 'en' {
  const lower = ` ${text.toLowerCase()} `
  const hits = SOMALI_HINTS.filter((hint) => lower.includes(` ${hint} `) || lower.includes(hint)).length
  return hits >= 1 ? 'so' : 'en'
}

export function extractPlateMention(text: string): string | null {
  const match = text.toUpperCase().match(/\b([A-Z]{2,4})[-\s]?(\d{3,6})([A-Z]{0,2})\b/)
  if (!match) return null
  return `${match[1]}${match[2]}${match[3]}`
}

export function isSensitiveRecordRequest(text: string): boolean {
  const hasPlate = Boolean(extractPlateMention(text))
  const personal = /tax|canshuur|license|ruqsad|owner|milkiile|balance|haraaga|baabuurkayga|my vehicle|taargo|plate/i.test(
    text,
  )
  return hasPlate && personal
}
