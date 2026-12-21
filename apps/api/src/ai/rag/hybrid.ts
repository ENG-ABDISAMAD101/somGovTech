import type { Db } from 'mongodb'
import {
  cosine,
  filterChunks,
  hashEmbedding,
  rankChunks,
  type RetrievalChunk,
  type RetrievalUser,
} from '@somgov/shared'
import { createEmbeddingsProvider } from '../embeddings/provider'

const RRF_K = 60

function mapChunk(doc: Record<string, any>): RetrievalChunk {
  return {
    id: doc._id,
    documentId: doc.documentId,
    documentTitle: doc.documentTitle,
    ministryId: doc.ministryId,
    departmentId: doc.departmentId,
    access: doc.access,
    section: doc.section,
    text: doc.text,
    embedding: doc.embedding,
  }
}

function rrfMerge(lists: RetrievalChunk[][], limit: number): RetrievalChunk[] {
  const scores = new Map<string, { chunk: RetrievalChunk; score: number }>()
  for (const list of lists) {
    list.forEach((chunk, index) => {
      const id = String(chunk.id)
      const add = 1 / (RRF_K + index + 1)
      const prev = scores.get(id)
      if (prev) prev.score += add
      else scores.set(id, { chunk, score: add })
    })
  }
  return [...scores.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((row) => row.chunk)
}

async function vectorSearch(
  db: Db,
  queryVector: number[],
  filter: Record<string, unknown>,
  limit: number,
): Promise<RetrievalChunk[] | null> {
  if (process.env.AI_HYBRID_RETRIEVAL === 'false') return null
  try {
    const pipeline = [
      {
        $vectorSearch: {
          index: 'chunks_vector_idx',
          path: 'embedding',
          queryVector,
          numCandidates: Math.max(100, limit * 10),
          limit,
          filter,
        },
      },
      {
        $project: {
          _id: 1,
          documentId: 1,
          documentTitle: 1,
          ministryId: 1,
          departmentId: 1,
          access: 1,
          section: 1,
          text: 1,
          embedding: 1,
          page: 1,
          score: { $meta: 'vectorSearchScore' },
        },
      },
    ]
    const rows = await db.collection('documentChunks').aggregate(pipeline).toArray()
    return rows.map(mapChunk)
  } catch {
    return null
  }
}

async function keywordSearch(
  db: Db,
  query: string,
  filter: Record<string, unknown>,
  limit: number,
): Promise<RetrievalChunk[] | null> {
  if (process.env.AI_HYBRID_RETRIEVAL === 'false') return null
  try {
    const must: unknown[] = [{ text: { query, path: ['text', 'documentTitle', 'section'] } }]
    const compoundFilter: unknown[] = []
    for (const [path, value] of Object.entries(filter)) {
      if (value !== undefined && value !== null) compoundFilter.push({ equals: { path, value } })
    }
    const pipeline = [
      {
        $search: {
          index: 'chunks_text_idx',
          compound: {
            must,
            filter: compoundFilter.length ? compoundFilter : undefined,
          },
        },
      },
      { $limit: limit },
      {
        $project: {
          _id: 1,
          documentId: 1,
          documentTitle: 1,
          ministryId: 1,
          departmentId: 1,
          access: 1,
          section: 1,
          text: 1,
          embedding: 1,
          page: 1,
        },
      },
    ]
    const rows = await db.collection('documentChunks').aggregate(pipeline).toArray()
    return rows.map(mapChunk)
  } catch {
    return null
  }
}

async function memoryFallback(
  db: Db,
  user: RetrievalUser,
  ministryId: string | undefined,
  query: string,
  queryVector: number[] | null,
  limit: number,
): Promise<RetrievalChunk[]> {
  const filter: Record<string, unknown> = { status: { $in: ['INDEXED', undefined, null] } }
  // legacy chunks may lack status — include them
  const mongoFilter = ministryId
    ? { ministryId, $or: [{ status: 'INDEXED' }, { status: { $exists: false } }] }
    : { $or: [{ status: 'INDEXED' }, { status: { $exists: false } }] }
  const docs = await db.collection('documentChunks').find(mongoFilter).limit(800).toArray()
  let visible = filterChunks(user, docs.map(mapChunk), ministryId || 'min-general')
  if (!ministryId) {
    visible = filterChunks(user, docs.map(mapChunk), 'min-general')
    // also allow all public-visible via filterChunks per ministry is awkward — use access filter
    visible = docs
      .map(mapChunk)
      .filter((c) => c.access === 'public' || user.role === 'SUPER_ADMIN' || user.role === 'ADMIN' || user.ministryIds.includes(c.ministryId))
  }
  if (queryVector) {
    return [...visible]
      .map((chunk) => ({
        chunk,
        score: cosine(queryVector, chunk.embedding ?? hashEmbedding(chunk.text)),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((row) => row.chunk)
  }
  return rankChunks(query, visible, limit)
}

export async function hybridRetrieve(options: {
  db: Db
  user: RetrievalUser
  ministryId?: string
  query: string
  language?: string
  limit?: number
}): Promise<{ chunks: RetrievalChunk[]; mode: 'hybrid' | 'memory' }> {
  const limit = options.limit ?? 8
  const embeddings = createEmbeddingsProvider()
  const [queryVector] = await embeddings.embed([options.query])

  const atlasFilter: Record<string, unknown> = { status: 'INDEXED' }
  if (options.ministryId) atlasFilter.ministryId = options.ministryId
  if (options.language && options.language !== 'mixed') atlasFilter.language = options.language

  const [vectorHits, keywordHits] = await Promise.all([
    vectorSearch(options.db, queryVector, atlasFilter, 40),
    keywordSearch(options.db, options.query, atlasFilter, 40),
  ])

  if (vectorHits || keywordHits) {
    const merged = rrfMerge([vectorHits ?? [], keywordHits ?? []], limit * 2)
    const visible = filterChunks(
      options.user,
      merged,
      options.ministryId || merged[0]?.ministryId || 'min-general',
    )
    // simple rerank: prefer chunks that appear in both lists
    const both = new Set((vectorHits ?? []).map((c) => String(c.id)).filter((id) => (keywordHits ?? []).some((k) => String(k.id) === id)))
    const reranked = [...visible].sort((a, b) => Number(both.has(String(b.id))) - Number(both.has(String(a.id))))
    return { chunks: reranked.slice(0, limit), mode: 'hybrid' }
  }

  const chunks = await memoryFallback(
    options.db,
    options.user,
    options.ministryId,
    options.query,
    queryVector,
    limit,
  )
  return { chunks, mode: 'memory' }
}
