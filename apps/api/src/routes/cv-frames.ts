import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { requirePermission } from '../guard'
import { HttpError } from '../http'
import {
  CV_FRAME_BODY_LIMIT,
  CV_FRAME_MAX_BYTES,
  CV_JOB_LEASE_MS,
  CV_JOB_MAX_ATTEMPTS,
  CV_WORKER_STALE_MS,
  CvValidationError,
  assertNoGroundTruth,
  checkFrameDimensions,
  cvTokenConfigured,
  decodeBase64Strict,
  effectiveOcrStatus,
  frameUploadSchema,
  inspectImage,
  jobResultSchema,
  safeId,
  sha256Hex,
  verifyCvToken,
  workerIdSchema,
} from '../cv-frames'

/**
 * SOMGOV dual-GPU frame pipeline: Colab (CARLA) uploads RGB frames, Kaggle (worker) claims jobs,
 * returns detections and plate reads from the RGB crop, and sends a heartbeat.
 *
 * All routes here are worker-only and require CV_INGEST_TOKEN in the x-cv-token header.
 * Every record is labelled source: 'simulated'. plate_ocr_status is stored as BLOCKED on every
 * plate read until real RGB OCR verification passes.
 */

const FRAME_ROUTE_BODY_LIMIT = CV_FRAME_BODY_LIMIT

function requireWorkerToken(req: FastifyRequest) {
  if (!cvTokenConfigured()) {
    throw new HttpError(503, 'CV_INGEST_TOKEN is not configured on the API', 'CV_TOKEN_NOT_CONFIGURED')
  }
  if (!verifyCvToken(req.headers['x-cv-token'])) {
    throw new HttpError(401, 'Worker token required', 'UNAUTHORIZED')
  }
}

function frameKey(simulationId: string, cameraId: string, frameId: string) {
  return `${simulationId}:${cameraId}:${frameId}`
}

function isoNow() {
  return new Date().toISOString()
}

export async function registerCvFrames(app: FastifyInstance) {
  const db = app.db
  const storage = app.storage

  /** Worker heartbeat (Kaggle or Colab). Upserts one row per workerId. */
  app.post('/cv/workers/heartbeat', async (req) => {
    requireWorkerToken(req)
    const body = z
      .object({
        workerId: workerIdSchema,
        kind: z.enum(['kaggle', 'colab', 'local']),
        gpuName: z.string().max(128).optional(),
        vramUsedMb: z.number().min(0).optional(),
        vramTotalMb: z.number().min(0).optional(),
        queueDepth: z.number().int().min(0).optional(),
        version: z.string().max(64).optional(),
      })
      .strict()
      .parse(req.body)
    const now = isoNow()
    await db.collection<any>('cvWorkers').updateOne(
      { _id: body.workerId },
      {
        $set: {
          kind: body.kind,
          gpuName: body.gpuName ?? null,
          vramUsedMb: body.vramUsedMb ?? null,
          vramTotalMb: body.vramTotalMb ?? null,
          queueDepth: body.queueDepth ?? null,
          version: body.version ?? null,
          lastHeartbeat: now,
          source: 'simulated',
        },
        $setOnInsert: { _id: body.workerId, firstSeen: now },
      },
      { upsert: true },
    )
    return { ok: true, workerId: body.workerId, lastHeartbeat: now }
  })

  /** Dashboard view of worker health. Status is derived from the last heartbeat age. */
  app.get('/cv/workers', { preHandler: requirePermission('camera:view') }, async () => {
    const rows = await db.collection<any>('cvWorkers').find({}).sort({ lastHeartbeat: -1 }).limit(50).toArray()
    const now = Date.now()
    return {
      workers: rows.map((row) => {
        const age = now - new Date(row.lastHeartbeat).getTime()
        return {
          workerId: row._id,
          kind: row.kind,
          status: age <= CV_WORKER_STALE_MS ? 'online' : 'stale',
          lastHeartbeat: row.lastHeartbeat,
          gpuName: row.gpuName,
          vramUsedMb: row.vramUsedMb,
          vramTotalMb: row.vramTotalMb,
          queueDepth: row.queueDepth,
          source: 'simulated',
        }
      }),
    }
  })

  /** Upload one RGB frame. Duplicate frames are reported, not stored twice. */
  app.post(
    '/cv/frames',
    { bodyLimit: FRAME_ROUTE_BODY_LIMIT },
    async (req, reply) => {
      requireWorkerToken(req)
      const body = frameUploadSchema.parse(req.body)
      if (body.source !== 'simulated') {
        throw new HttpError(400, 'CARLA frames must use source=simulated', 'INVALID_SOURCE')
      }

      const bytes = decodeBase64Strict(body.imageBase64)
      if (bytes.length === 0) throw new HttpError(400, 'Empty frame', 'IMAGE_EMPTY')
      if (bytes.length > CV_FRAME_MAX_BYTES) {
        throw new HttpError(413, `Frame exceeds ${CV_FRAME_MAX_BYTES} bytes`, 'FRAME_TOO_LARGE')
      }
      if (sha256Hex(bytes) !== body.sha256) {
        throw new HttpError(400, 'sha256 does not match the uploaded bytes', 'HASH_MISMATCH')
      }

      let info
      try {
        info = inspectImage(bytes)
        checkFrameDimensions(info, { width: body.width, height: body.height })
      } catch (error) {
        if (error instanceof CvValidationError) throw new HttpError(400, error.message, error.code)
        throw error
      }

      const key = frameKey(body.simulationId, body.cameraId, body.frameId)
      const existing = await db.collection<any>('cvFrames').findOne({ _id: key })
      if (existing) {
        if (existing.sha256 === body.sha256) {
          return reply.code(200).send({
            ok: true,
            duplicate: true,
            reason: 'same frameId and sha256',
            frameId: body.frameId,
            jobId: existing.jobId,
            status: existing.status,
          })
        }
        throw new HttpError(409, 'frameId already used with different content', 'FRAME_ID_CONFLICT')
      }

      // Same bytes under a new frameId for the same camera and simulation: flag, do not enqueue again.
      const sameContent = await db
        .collection('cvFrames')
        .findOne({ simulationId: body.simulationId, cameraId: body.cameraId, sha256: body.sha256 })
      if (sameContent) {
        return reply.code(200).send({
          ok: true,
          duplicate: true,
          reason: 'identical image already stored for this camera',
          frameId: body.frameId,
          originalFrameId: sameContent.frameId,
          jobId: sameContent.jobId,
          status: sameContent.status,
        })
      }

      const ext = info.mime === 'image/png' ? 'png' : 'jpg'
      const storageKey = `cv-frames/${body.simulationId}/${body.cameraId}/${body.frameId}.${ext}`
      await storage.put(storageKey, bytes, info.mime)

      const jobId = randomUUID()
      const now = isoNow()
      await db.collection<any>('cvJobs').insertOne({
        _id: jobId,
        kind: 'carla-frame',
        frameKey: key,
        simulationId: body.simulationId,
        status: 'queued',
        attempts: 0,
        workerId: null,
        leaseUntil: null,
        lastError: null,
        source: 'simulated',
        createdAt: now,
        updatedAt: now,
      })
      await db.collection<any>('cvFrames').insertOne({
        _id: key,
        simulationId: body.simulationId,
        cameraId: body.cameraId,
        frameId: body.frameId,
        capturedAt: body.capturedAt,
        sha256: body.sha256,
        mime: info.mime,
        width: info.width,
        height: info.height,
        sizeBytes: bytes.length,
        storageKey,
        jobId,
        status: 'queued',
        source: 'simulated',
        simulationEnvironment: 'carla',
        createdAt: now,
      })

      return reply.code(201).send({
        ok: true,
        duplicate: false,
        frameId: body.frameId,
        jobId,
        status: 'queued',
        width: info.width,
        height: info.height,
        mime: info.mime,
        sizeBytes: bytes.length,
        source: 'simulated',
      })
    },
  )

  /** Claim the oldest queued job. Expired leases are returned to the queue first. */
  app.post('/cv/jobs/claim', async (req) => {
    // Optional simulationId narrows the claim to one simulation (per-simulation workers and tests).
    requireWorkerToken(req)
    const { workerId, simulationId } = z
      .object({ workerId: workerIdSchema, simulationId: safeId.optional() })
      .strict()
      .parse(req.body)
    const now = new Date()

    // Return expired leases to the queue before claiming.
    await db.collection<any>('cvJobs').updateMany(
      { status: 'running', leaseUntil: { $lt: now.toISOString() } },
      { $set: { status: 'queued', workerId: null, leaseUntil: null, updatedAt: now.toISOString() } },
    )

    const job = await db.collection<any>('cvJobs').findOneAndUpdate(
      simulationId ? { status: 'queued', simulationId } : { status: 'queued' },
      {
        $set: {
          status: 'running',
          workerId,
          leaseUntil: new Date(now.getTime() + CV_JOB_LEASE_MS).toISOString(),
          updatedAt: now.toISOString(),
        },
        $inc: { attempts: 1 },
      },
      { sort: { createdAt: 1 }, returnDocument: 'after' },
    )
    if (!job) return { job: null }

    const frame = await db.collection<any>('cvFrames').findOne({ _id: job.frameKey })
    if (!frame) throw new HttpError(500, 'Job has no frame record', 'INTERNAL')
    return {
      job: {
        id: job._id,
        attempt: job.attempts,
        leaseUntil: job.leaseUntil,
        frameId: frame.frameId,
        simulationId: frame.simulationId,
        cameraId: frame.cameraId,
        capturedAt: frame.capturedAt,
        mime: frame.mime,
        width: frame.width,
        height: frame.height,
        sha256: frame.sha256,
        imagePath: `/cv/jobs/${job._id}/image`,
        source: 'simulated',
      },
    }
  })

  /** Fetch the frame bytes for a job this worker holds. */
  app.get('/cv/jobs/:id/image', async (req, reply) => {
    requireWorkerToken(req)
    const { id } = req.params as { id: string }
    const workerId = String(req.headers['x-worker-id'] || '')
    const job = await db.collection<any>('cvJobs').findOne({ _id: id })
    if (!job) throw new HttpError(404, 'Job not found', 'NOT_FOUND')
    if (job.status !== 'running' || job.workerId !== workerId) {
      throw new HttpError(409, 'Job is not leased to this worker', 'LEASE_LOST')
    }
    const frame = await db.collection<any>('cvFrames').findOne({ _id: job.frameKey })
    if (!frame) throw new HttpError(500, 'Job has no frame record', 'INTERNAL')
    const bytes = await storage.get(frame.storageKey)
    return reply.type(frame.mime).header('cache-control', 'no-store').send(bytes)
  })

  /** Submit detections and plate reads for a leased job. Plate reads must come from the RGB crop. */
  app.post('/cv/jobs/:id/result', async (req, reply) => {
    requireWorkerToken(req)
    const { id } = req.params as { id: string }
    try {
      assertNoGroundTruth(req.body)
    } catch (error) {
      if (error instanceof CvValidationError) throw new HttpError(400, error.message, error.code)
      throw error
    }
    const body = jobResultSchema.parse(req.body)

    const job = await db.collection<any>('cvJobs').findOne({ _id: id })
    if (!job) throw new HttpError(404, 'Job not found', 'NOT_FOUND')
    if (job.status === 'done' && job.workerId === body.workerId) {
      return reply.code(200).send({ ok: true, duplicate: true, jobId: id })
    }
    if (job.status !== 'running' || job.workerId !== body.workerId) {
      throw new HttpError(409, 'Job is not leased to this worker', 'LEASE_LOST')
    }
    if (!job.leaseUntil || new Date(job.leaseUntil).getTime() < Date.now()) {
      throw new HttpError(409, 'Lease expired; job was requeued', 'LEASE_EXPIRED')
    }

    const frame = await db.collection<any>('cvFrames').findOne({ _id: job.frameKey })
    if (!frame) throw new HttpError(500, 'Job has no frame record', 'INTERNAL')

    const now = isoNow()
    const reads = body.plateReads.map((read, index) => ({
      _id: `${id}:${index}`,
      jobId: id,
      frameKey: job.frameKey,
      simulationId: frame.simulationId,
      cameraId: frame.cameraId,
      frameId: frame.frameId,
      recognizedPlate: read.recognizedPlate ?? null,
      ocrConfidence: read.ocrConfidence,
      ocrStatus: effectiveOcrStatus(read),
      cropSha256: read.cropSha256,
      bbox: read.bbox ?? null,
      inputSource: body.inputSource,
      // Stays BLOCKED until real RGB OCR verification passes (see LIVE_FINAL_REPORT.md).
      plateOcrStatus: 'BLOCKED',
      workerId: body.workerId,
      source: 'simulated',
      createdAt: now,
    }))
    if (reads.length) {
      await db.collection<any>('cvPlateReads').insertMany(reads, { ordered: true })
    }

    const detections = body.detections.map((d, index) => ({
      _id: `${id}:d${index}`,
      jobId: id,
      frameKey: job.frameKey,
      class: d.class,
      confidence: d.confidence,
      bbox: d.bbox,
      source: 'simulated',
      createdAt: now,
    }))
    if (detections.length) {
      await db.collection<any>('cvDetections').insertMany(detections, { ordered: true })
    }

    await db.collection<any>('cvJobs').updateOne(
      { _id: id },
      { $set: { status: 'done', leaseUntil: null, latenciesMs: body.latenciesMs ?? null, updatedAt: now } },
    )
    await db.collection<any>('cvFrames').updateOne({ _id: job.frameKey }, { $set: { status: 'processed', processedAt: now } })

    return {
      ok: true,
      jobId: id,
      plateReads: reads.length,
      detections: detections.length,
      plateOcrStatus: 'BLOCKED',
      source: 'simulated',
    }
  })

  /** Worker reports a failure. The job is requeued until CV_JOB_MAX_ATTEMPTS, then marked failed. */
  app.post('/cv/jobs/:id/fail', async (req) => {
    requireWorkerToken(req)
    const { id } = req.params as { id: string }
    const body = z.object({ workerId: workerIdSchema, error: z.string().max(300) }).strict().parse(req.body)
    const job = await db.collection<any>('cvJobs').findOne({ _id: id })
    if (!job) throw new HttpError(404, 'Job not found', 'NOT_FOUND')
    if (job.status !== 'running' || job.workerId !== body.workerId) {
      throw new HttpError(409, 'Job is not leased to this worker', 'LEASE_LOST')
    }
    const exhausted = job.attempts >= CV_JOB_MAX_ATTEMPTS
    const now = isoNow()
    await db.collection<any>('cvJobs').updateOne(
      { _id: id },
      {
        $set: {
          status: exhausted ? 'failed' : 'queued',
          workerId: null,
          leaseUntil: null,
          lastError: body.error,
          updatedAt: now,
        },
      },
    )
    return { ok: true, jobId: id, status: exhausted ? 'failed' : 'queued', attempts: job.attempts }
  })

  /** Counts for the dashboard and for the runtime health check. */
  app.get('/cv/status', { preHandler: requirePermission('camera:view') }, async () => {
    const jobs = db.collection<any>('cvJobs')
    const [queued, running, done, failed] = await Promise.all([
      jobs.countDocuments({ status: 'queued' }),
      jobs.countDocuments({ status: 'running' }),
      jobs.countDocuments({ status: 'done' }),
      jobs.countDocuments({ status: 'failed' }),
    ])
    const [frames, plateReads] = await Promise.all([
      db.collection<any>('cvFrames').countDocuments({}),
      db.collection<any>('cvPlateReads').countDocuments({}),
    ])
    return { queued, running, done, failed, frames, plateReads, source: 'simulated', plateOcrStatus: 'BLOCKED' }
  })

}
