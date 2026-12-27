import type { Db } from 'mongodb'
import type { EventBus } from '../../bus'
import type { ObjectStorage } from '../../storage'
import { enqueueIngestion as enqueue, type IngestJob } from './queues'
import { runIngestionJob, startIngestionWorker } from './ingestion'
import { startWhatsAppWorker } from './chat'

export async function enqueueIngestion(job: IngestJob) {
  return enqueue(job)
}

export async function runInlineIngest(db: Db, storage: ObjectStorage, job: IngestJob) {
  return runIngestionJob(db, storage, job)
}

export async function startAiWorkers(db: Db, storage: ObjectStorage, bus?: EventBus) {
  if (process.env.AI_WORKERS_ENABLED === 'false') return []
  const workers = []
  const ingest = await startIngestionWorker(db, storage)
  if (ingest) workers.push(ingest)
  if (bus) {
    const chat = await startWhatsAppWorker(db, bus)
    if (chat) workers.push(chat)
  }
  return workers
}
