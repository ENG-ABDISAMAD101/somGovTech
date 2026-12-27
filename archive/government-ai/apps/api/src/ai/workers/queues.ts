import { Queue, Worker, type ConnectionOptions, type Job } from 'bullmq'
import Redis from 'ioredis'

export const QUEUE_INGESTION = 'somgov-ingestion'
export const QUEUE_WHATSAPP = 'somgov-whatsapp-inbound'
export const QUEUE_DLQ = 'somgov-dead-letter'

let connection: Redis | null = null

export function redisConnection(): Redis | null {
  if (connection) return connection
  if (!process.env.REDIS_URL || process.env.NODE_ENV === 'test') return null
  try {
    connection = new Redis(process.env.REDIS_URL, {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      lazyConnect: true,
      connectTimeout: 2000,
    })
    return connection
  } catch {
    return null
  }
}

export function bullConnection(): ConnectionOptions | null {
  const url = process.env.REDIS_URL
  if (!url || process.env.NODE_ENV === 'test') return null
  return { url, maxRetriesPerRequest: null }
}

export type IngestJob = { documentId: string; version: number }
export type WhatsAppJob = {
  providerMessageId?: string
  from: string
  body: string
  transcript?: string
  ip?: string
}

let ingestionQueue: Queue<IngestJob> | null = null
let whatsappQueue: Queue<WhatsAppJob> | null = null
let dlq: Queue | null = null

export async function getQueues() {
  const conn = bullConnection()
  if (!conn) return null
  if (!ingestionQueue) {
    const redis = redisConnection()
    if (redis && redis.status !== 'ready') {
      try {
        await redis.connect()
      } catch {
        return null
      }
    }
    ingestionQueue = new Queue(QUEUE_INGESTION, { connection: conn })
    whatsappQueue = new Queue(QUEUE_WHATSAPP, { connection: conn })
    dlq = new Queue(QUEUE_DLQ, { connection: conn })
  }
  return { ingestionQueue: ingestionQueue!, whatsappQueue: whatsappQueue!, dlq: dlq! }
}

export async function enqueueIngestion(job: IngestJob) {
  const queues = await getQueues()
  if (!queues) return { queued: false as const, mode: 'inline' as const }
  const added = await queues.ingestionQueue.add('ingest', job, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 2000 },
    removeOnComplete: 1000,
    removeOnFail: 5000,
  })
  return { queued: true as const, mode: 'bullmq' as const, jobId: added.id }
}

export async function enqueueWhatsApp(job: WhatsAppJob) {
  const queues = await getQueues()
  if (!queues) return { queued: false as const, mode: 'inline' as const }
  const jobId = job.providerMessageId || undefined
  const added = await queues.whatsappQueue.add('inbound', job, {
    jobId,
    attempts: 5,
    backoff: { type: 'exponential', delay: 1000 },
    removeOnComplete: 2000,
    removeOnFail: 5000,
  })
  return { queued: true as const, mode: 'bullmq' as const, jobId: added.id }
}

export async function moveToDlq(queueName: string, job: Job, error: unknown) {
  const queues = await getQueues()
  if (!queues) return
  await queues.dlq.add('failed', {
    queueName,
    jobId: job.id,
    data: job.data,
    error: error instanceof Error ? error.message : String(error),
    at: new Date().toISOString(),
  })
}

export { Worker }
