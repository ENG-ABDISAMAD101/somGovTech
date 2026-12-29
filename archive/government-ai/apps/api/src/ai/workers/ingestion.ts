// @ts-nocheck
import { randomUUID } from 'node:crypto'
import type { Db } from 'mongodb'
import { sanitizeChunk } from '@somgov/shared'
import type { ObjectStorage } from '../../storage'
import { createEmbeddingsProvider } from '../embeddings/provider'
import { extractText, splitChunksSemantic } from '../ingest/extract'
import { bullConnection, moveToDlq, QUEUE_INGESTION, Worker, type IngestJob } from './queues'

export async function runIngestionJob(
  db: Db,
  storage: ObjectStorage,
  data: IngestJob,
) {
  const docs = db.collection('documents')
  const chunks = db.collection('documentChunks')
  const doc = await docs.findOne({ _id: data.documentId as any })
  if (!doc) throw new Error(`Document ${data.documentId} not found`)

  await docs.updateOne(
    { _id: data.documentId as any },
    {
      $set: {
        status: 'PROCESSING',
        'processing.progressPct': 5,
        'processing.message': 'Extracting text',
        'processing.startedAt': new Date(),
        updatedAt: new Date(),
      },
    },
  )

  let text = ''
  let needsOcr = false
  if (doc.file?.key) {
    const buf = await storage.get(doc.file.key)
    if (!buf) throw new Error('Source file missing in object storage')
    const extracted = await extractText(doc.file.originalName || 'file.txt', buf)
    text = extracted.text
    needsOcr = extracted.needsOcr
  } else if (doc.bodyText) {
    text = String(doc.bodyText)
  }

  if (!text.trim()) {
    await docs.updateOne(
      { _id: data.documentId as any },
      {
        $set: {
          status: 'FAILED',
          'processing.progressPct': 100,
          'processing.message': needsOcr ? 'OCR required but unavailable' : 'No extractable text',
          'processing.error': needsOcr ? 'needs_ocr' : 'empty_text',
          'processing.finishedAt': new Date(),
          updatedAt: new Date(),
        },
      },
    )
    return { ok: false, reason: 'empty' }
  }

  await docs.updateOne(
    { _id: data.documentId as any },
    { $set: { 'processing.progressPct': 35, 'processing.message': 'Chunking', updatedAt: new Date() } },
  )

  const pieces = splitChunksSemantic(text)
  const embeddings = createEmbeddingsProvider()
  const version = data.version || doc.version || 1

  await chunks.updateMany(
    { documentId: data.documentId, status: 'INDEXED' },
    { $set: { status: 'STALE', updatedAt: new Date() } },
  )

  await docs.updateOne(
    { _id: data.documentId as any },
    { $set: { 'processing.progressPct': 55, 'processing.message': 'Embedding', updatedAt: new Date() } },
  )

  const batchSize = 16
  let chunkCount = 0
  for (let i = 0; i < pieces.length; i += batchSize) {
    const batch = pieces.slice(i, i + batchSize)
    const vectors = await embeddings.embed(batch.map((p) => p.text))
    const rows = batch.map((piece, idx) => ({
      _id: randomUUID(),
      documentId: data.documentId,
      documentTitle: doc.title,
      ministryId: doc.ministryId,
      departmentId: doc.departmentId,
      access: doc.access,
      language: doc.language || 'mixed',
      status: 'INDEXED',
      version,
      section: piece.section,
      page: piece.page ?? i + idx + 1,
      chunkIndex: i + idx,
      text: sanitizeChunk(piece.text),
      tokenEstimate: Math.ceil(piece.text.split(/\s+/).length * 1.3),
      embedding: vectors[idx],
      embeddingModel: embeddings.model,
      headingPath: piece.headingPath,
      hasTable: piece.hasTable,
      createdAt: new Date(),
      updatedAt: new Date(),
      source: doc.source || 'recorded',
    }))
    if (rows.length) await chunks.insertMany(rows as any)
    chunkCount += rows.length
    const pct = 55 + Math.floor((45 * chunkCount) / Math.max(pieces.length, 1))
    await docs.updateOne(
      { _id: data.documentId as any },
      { $set: { 'processing.progressPct': Math.min(95, pct), updatedAt: new Date() } },
    )
  }

  await docs.updateOne(
    { _id: data.documentId as any },
    {
      $set: {
        status: 'INDEXED',
        chunkCount,
        indexedAt: new Date(),
        'processing.progressPct': 100,
        'processing.message': 'Indexed',
        'processing.error': null,
        'processing.finishedAt': new Date(),
        updatedAt: new Date(),
      },
    },
  )

  await db.collection('ministries').updateOne(
    { _id: doc.ministryId as any },
    {
      $inc: { 'stats.documentCount': 0, 'stats.chunkCount': chunkCount },
      $set: { updatedAt: new Date() },
    },
  )

  return { ok: true, chunkCount }
}

export async function startIngestionWorker(db: Db, storage: ObjectStorage) {
  const conn = bullConnection()
  if (!conn || process.env.AI_WORKERS_ENABLED === 'false') return null
  const worker = new Worker<IngestJob>(
    QUEUE_INGESTION,
    async (job) => runIngestionJob(db, storage, job.data),
    { connection: conn, concurrency: Number(process.env.AI_INGEST_CONCURRENCY || 2) },
  )
  worker.on('failed', async (job, err) => {
    if (job) {
      await moveToDlq(QUEUE_INGESTION, job, err)
      await db.collection('documents').updateOne(
        { _id: job.data.documentId as any },
        {
          $set: {
            status: 'FAILED',
            'processing.error': err.message,
            'processing.message': 'Ingestion failed',
            'processing.finishedAt': new Date(),
            updatedAt: new Date(),
          },
        },
      )
    }
  })
  return worker
}
