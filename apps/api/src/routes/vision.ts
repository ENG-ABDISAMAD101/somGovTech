import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import {
  NOT_A_VIOLATION_VISION,
  VISION_CAMERAS,
  formatPlate,
  hasPermission,
  normalizePlate,
  normalizeStandardEvents,
  resolveOcrPlateAgainstRegistry,
  taxStatusToOverlayColor,
  type DataSource,
  type TrafficEventFile,
} from '@somgov/shared'
import { z } from 'zod'
import { audit } from '../audit'
import { invalidateLiveRegistryCache, presentVehiclesLive } from '../domain'
import { requirePermission, toAuthUser } from '../guard'
import { HttpError, parse, pub } from '../http'
import {
  VISION_MAX_UPLOAD_BYTES,
  VISION_PART_SIZE,
  createDiskCache,
  looksLikeVideoContainer,
  parseBytesRange,
  type CompletedPart,
  type MultipartSession,
} from '../storage'
import { maybeAlertTaxDue, taxAlertOnCooldown } from '../tax-alerts'
import { streamFetch, streamUnavailableError } from '../vision-stream'

const createSceneSchema = z.object({
  name: z.string().min(2).max(120),
  cameraId: z.string().min(2).max(64),
  cameraName: z.string().min(1).max(120).optional(),
  fileName: z.string().min(1).max(260),
  fileSize: z.number().int().positive().max(VISION_MAX_UPLOAD_BYTES),
  contentType: z.string().min(3).max(120).default('video/mp4'),
  /** Optional matching timestamp-based events JSON, uploaded alongside the video. */
  hasEvents: z.boolean().default(false),
  /** Queue vehicle detection and tracking once the upload completes. */
  process: z.boolean().default(false),
  location: z.string().trim().max(160).optional(),
  /** Detection settings read by the vision worker. */
  analysisSettings: z
    .object({
      vehicleModel: z.string().default('yolo11n'),
      plateModel: z.string().default('crop-ocr'),
      ocrEngine: z.string().default('paddleocr'),
      confThreshold: z.number().min(0.1).max(0.95).default(0.25),
      iouThreshold: z.number().min(0.1).max(0.9).default(0.5),
      /** Tracks whose median confidence is below this are uncertain and shown red. */
      inspectionConfidence: z.number().min(0).max(1).default(0.35),
      /** How long a lost vehicle keeps its ID. */
      trackTimeoutSec: z.number().min(0.3).max(10).default(1.5),
      /** Optional renaming of model classes. Off by default: renaming "truck" mislabelled real trucks. */
      classMap: z.record(z.enum(['bajaj', 'car', 'bus', 'truck', 'motorcycle', 'bicycle'])).default({}),
      tracker: z.enum(['bytetrack', 'botsort']).default('bytetrack'),
      stabilize: z.boolean().default(false),
      device: z.enum(['auto', 'cpu', 'cuda']).default('auto'),
      /** Detection/OCR sample rate; ByteTrack runs only on sampled frames (IDs stay consistent at this cadence). */
      sampleFps: z.number().min(1).max(15).default(8),
      inferenceBackend: z.enum(['auto', 'torch', 'onnx', 'openvino']).default('auto'),
      imgsz: z.number().int().min(320).max(960).default(768),
    })
    .optional(),
})

const completeUploadSchema = z.object({
  parts: z
    .array(
      z.object({
        partNumber: z.number().int().min(1).max(10000),
        etag: z.string().min(1),
      }),
    )
    .min(1),
})

function cameraLabel(cameraId: string, override?: string) {
  if (override?.trim()) return override.trim()
  return VISION_CAMERAS.find((c) => c.id === cameraId)?.name || cameraId
}

const MAX_EVENTS_BYTES = 5 * 1024 * 1024

/** Read + validate a stored events JSON (standard format). Throws HttpError on any problem. */
async function readEventsFile(app: FastifyInstance, key: string, sceneCameraId: string): Promise<TrafficEventFile> {
  const head = await app.storage.head(key)
  if (!head?.size) throw new HttpError(400, 'Events file was not uploaded', 'EVENTS_MISSING')
  if (head.size > MAX_EVENTS_BYTES) throw new HttpError(400, 'Events file is too large (max 5 MB)', 'INVALID_EVENTS')
  const buf = await app.storage.get(key)
  let raw: unknown
  try {
    raw = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''))
  } catch {
    throw new HttpError(400, 'Events file is not valid JSON', 'INVALID_EVENTS')
  }
  let file: TrafficEventFile
  try {
    file = normalizeStandardEvents(raw)
  } catch (err) {
    throw new HttpError(400, err instanceof Error ? err.message : 'Invalid events file', 'INVALID_EVENTS')
  }
  if (file.cameraId !== sceneCameraId) {
    throw new HttpError(
      400,
      `Events file is for camera ${file.cameraId}, but this scene is for ${sceneCameraId}`,
      'CAMERA_MISMATCH',
    )
  }
  return file
}

/** Reads a scene that was just written; a missing row is reported as 404 instead of crashing the presenter. */
async function loadScene(app: FastifyInstance, id: string) {
  const doc = await app.db.collection('visionScenes').findOne({ _id: id })
  if (!doc) throw new HttpError(404, 'Scene not found', 'NOT_FOUND')
  return doc
}

function presentScene(doc: Record<string, any>) {
  const base = pub(doc) as Record<string, unknown>
  return {
    ...base,
    hasTracks: Boolean(doc.tracksKey),
    hasEvents: Boolean(doc.eventsKey),
    eventCount: typeof doc.eventCount === 'number' ? doc.eventCount : null,
    source: (doc.source || 'recorded') as DataSource,
    establishesViolation: false,
    disclaimer: NOT_A_VIOLATION_VISION,
    taxColorNote: 'GREEN=paid RED=due BLUE=unknown (DB GRAY mapped to BLUE in UI)',
  }
}

/** The disk copy of a stored object when there is a complete one, otherwise the storage itself. */
async function sourceFor(app: FastifyInstance, key: string, expectedSize?: number) {
  const disk = createDiskCache()
  const copy = await disk.head(key)
  return copy?.size && (!expectedSize || copy.size === expectedSize) ? disk : app.storage
}

async function enqueueJob(app: FastifyInstance, sceneId: string) {
  const stamped = new Date().toISOString()
  const existing = await app.db.collection('visionJobs').findOne({
    sceneId,
    status: { $in: ['queued', 'running'] },
  })
  if (existing) return String(existing._id)

  const jobId = `vjob-${randomUUID()}`
  await app.db.collection('visionJobs').insertOne({
    _id: jobId,
    sceneId,
    status: 'queued',
    attempt: 0,
    lockedBy: null,
    lockedAt: null,
    cursor: null,
    error: null,
    createdAt: stamped,
    updatedAt: stamped,
  })
  await app.db.collection('visionScenes').updateOne(
    { _id: sceneId },
    {
      $set: {
        status: 'QUEUED',
        progress: 0,
        progressMessage: 'Queued for analysis',
        jobId,
        error: null,
        updatedAt: stamped,
      },
    },
  )
  return jobId
}

export async function registerVision(app: FastifyInstance) {
  const view = { preHandler: requirePermission('camera:view') }
  const manage = { preHandler: requirePermission('camera:manage') }

  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => {
    done(null, body)
  })
  app.addContentTypeParser('image/jpeg', { parseAs: 'buffer' }, (_req, body, done) => {
    done(null, body)
  })

  app.get('/vision/stats', view, async () => {
    const scenes = await app.db.collection('visionScenes').find().toArray()
    const total = scenes.length
    const processing = scenes.filter((s) => ['UPLOADING', 'QUEUED', 'ANALYZING'].includes(s.status)).length
    const completed = scenes.filter((s) => s.status === 'READY').length
    const vehicles = scenes.reduce((n, s) => n + (Number(s.totalVehicles) || 0), 0)
    const plates = scenes.reduce((n, s) => n + (Number(s.recognizedPlates) || 0), 0)
    const rateDenom = scenes.filter((s) => s.status === 'READY' && Number(s.totalVehicles) > 0)
    const recognitionRate =
      rateDenom.length === 0
        ? null
        : rateDenom.reduce((n, s) => n + (Number(s.recognitionRate) || 0), 0) / rateDenom.length
    return {
      totalRecordings: total,
      processing,
      completedAnalyses: completed,
      vehiclesDetected: vehicles,
      platesRecognized: plates,
      recognitionRate,
      source: 'recorded' as DataSource,
    }
  })

  app.get('/vision/cameras', view, async () => {
    const rows = await app.db
      .collection('cameras')
      .find({})
      .project({ name: 1, code: 1, district: 1 })
      .sort({ name: 1 })
      .toArray()
    if (rows.length) {
      return {
        cameras: rows.map((row) => ({
          id: String(row._id),
          name: String(row.name || row._id),
          code: row.code ? String(row.code) : undefined,
          district: row.district ? String(row.district) : undefined,
        })),
      }
    }
    return { cameras: VISION_CAMERAS }
  })

  app.get('/vision/scenes', view, async (req) => {
    const q = req.query as { status?: string; ready?: string }
    const filter: Record<string, unknown> = {}
    if (q.status) filter.status = q.status
    if (q.ready === '1') filter.status = 'READY'
    const rows = await app.db.collection('visionScenes').find(filter).sort({ createdAt: -1 }).limit(200).toArray()
    return { scenes: rows.map((row) => presentScene(row)) }
  })

  app.get('/vision/scenes/:id', view, async (req) => {
    const id = (req.params as { id: string }).id
    const doc = await app.db.collection('visionScenes').findOne({ _id: id })
    if (!doc) throw new HttpError(404, 'Scene not found', 'NOT_FOUND')
    return { scene: presentScene(doc) }
  })

  app.post('/vision/scenes', manage, async (req) => {
    const body = parse(createSceneSchema, req.body)
    if (body.fileSize > VISION_MAX_UPLOAD_BYTES) {
      throw new HttpError(400, `File exceeds max upload size (${VISION_MAX_UPLOAD_BYTES} bytes)`, 'TOO_LARGE')
    }
    const ext = body.fileName.toLowerCase().endsWith('.mov') ? 'mov' : 'mp4'
    const contentType =
      (body.contentType ?? '').includes('quicktime') || ext === 'mov' ? 'video/quicktime' : 'video/mp4'
    const sceneId = `vscn-${randomUUID()}`
    const key = `videos/${sceneId}/original.${ext}`
    const stamped = new Date().toISOString()
    const session = await app.storage.createMultipart(key, contentType)
    const partCount = Math.ceil(body.fileSize / VISION_PART_SIZE)
    const eventsKey = body.hasEvents ? `videos/${sceneId}/events.json` : null

    await app.db.collection('visionScenes').insertOne({
      _id: sceneId,
      name: body.name.trim(),
      cameraId: body.cameraId,
      cameraName: cameraLabel(body.cameraId, body.cameraName),
      originalVideoKey: key,
      analyzedVideoKey: null,
      previewVideoKey: null,
      tracksKey: null,
      rawTracksKey: null,
      thumbnailKey: null,
      reportKey: null,
      status: 'UPLOADING',
      progress: 0,
      progressMessage: 'Awaiting upload',
      duration: null,
      fps: null,
      width: null,
      height: null,
      processingDevice: null,
      totalVehicles: 0,
      recognizedPlates: 0,
      recognitionRate: null,
      source: 'recorded' as DataSource,
      establishesViolation: false,
      analysisSettings: body.process ? createSceneSchema.shape.analysisSettings.parse(body.analysisSettings ?? {}) : null,
      processRequested: body.process,
      location: body.location || null,
      detection: null,
      eventsKey: null,
      eventsSceneId: null,
      eventCount: null,
      upload: {
        uploadId: session.uploadId,
        key,
        contentType,
        mode: session.mode,
        hasEvents: body.hasEvents,
        eventsKey,
        fileName: body.fileName,
        fileSize: body.fileSize,
        partSize: VISION_PART_SIZE,
        partCount,
        partsCompleted: [] as CompletedPart[],
        bytesReceived: 0,
        createdAt: stamped,
      },
      jobId: null,
      error: null,
      createdBy: req.authUser!.id,
      createdAt: stamped,
      updatedAt: stamped,
      completedAt: null,
    })

    await audit(req, {
      action: 'vision.scene.create',
      resource: 'visionScene',
      resourceId: sceneId,
      meta: { cameraId: body.cameraId, fileSize: body.fileSize },
    })

    // One round trip: every part URL (and the events URL) is returned now, so the browser uploads
    // straight to storage without asking the API for each part. S3/R2 → presigned; local → API path.
    const parts = await Promise.all(
      Array.from({ length: partCount }, async (_, i) => {
        const partNumber = i + 1
        const signed = await app.storage.presignUploadPart(session, partNumber)
        return {
          partNumber,
          url: signed.url,
          headers: signed.headers,
          localPath: `/vision/scenes/${sceneId}/upload/parts/${partNumber}`,
        }
      }),
    )
    const events = eventsKey
      ? { url: await app.storage.presignPut(eventsKey), localPath: `/vision/scenes/${sceneId}/events` }
      : null

    return {
      scene: presentScene(await loadScene(app, sceneId)),
      upload: {
        uploadId: session.uploadId,
        key,
        mode: session.mode,
        partSize: VISION_PART_SIZE,
        partCount,
        maxBytes: VISION_MAX_UPLOAD_BYTES,
        parts,
        events,
      },
    }
  })

  app.put(
    '/vision/scenes/:id/upload/parts/:partNumber',
    {
      ...manage,
      bodyLimit: VISION_PART_SIZE + 1024 * 1024,
    },
    async (req, reply) => {
    const { id, partNumber: pn } = req.params as { id: string; partNumber: string }
    const partNumber = Number(pn)
    const doc = await app.db.collection('visionScenes').findOne({ _id: id })
    if (!doc?.upload) throw new HttpError(404, 'Upload session not found', 'NOT_FOUND')
    const body = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(typeof req.body === 'string' ? req.body : '')
    if (!body.length) throw new HttpError(400, 'Empty part', 'VALIDATION')
    if (partNumber === 1 && body.length >= 12 && !looksLikeVideoContainer(body)) {
      throw new HttpError(400, 'File does not look like MP4/MOV', 'INVALID_VIDEO')
    }
    const session: MultipartSession = {
      uploadId: doc.upload.uploadId,
      key: doc.upload.key,
      contentType: doc.upload.contentType,
      mode: doc.upload.mode,
    }
    const part = await app.storage.uploadPartLocal(session, partNumber, body)
    const partWithSize = { ...part, size: body.length }
    const partsCompleted = [
      ...(doc.upload.partsCompleted || []).filter((p: CompletedPart & { size?: number }) => p.partNumber !== partNumber),
      partWithSize,
    ]
    // Recompute from unique parts — never double-count retries (that stuck progress at 99%)
    const bytesReceived = partsCompleted.reduce((sum: number, p: { size?: number }) => sum + (p.size || 0), 0)
    const fileSize = Math.max(1, Number(doc.upload.fileSize) || 1)
    const pct = Math.min(99, Math.round((bytesReceived / fileSize) * 100))
    await app.db.collection('visionScenes').updateOne(
      { _id: id },
      {
        $set: {
          'upload.partsCompleted': partsCompleted,
          'upload.bytesReceived': bytesReceived,
          progress: pct,
          progressMessage: `Uploading ${pct}% (part ${partNumber}/${doc.upload.partCount || '?'})`,
          updatedAt: new Date().toISOString(),
        },
      },
    )
    return reply.send({ part: partWithSize })
    },
  )

  /** Local storage only: the events JSON goes through the API. S3/R2 uses the presigned PUT instead. */
  app.put(
    '/vision/scenes/:id/events',
    { ...manage, bodyLimit: MAX_EVENTS_BYTES + 1024 },
    async (req) => {
      const id = (req.params as { id: string }).id
      const doc = await app.db.collection('visionScenes').findOne({ _id: id })
      if (!doc?.upload) throw new HttpError(404, 'Upload session not found', 'NOT_FOUND')
      if (!doc.upload.hasEvents || !doc.upload.eventsKey) {
        throw new HttpError(400, 'This scene was created without an events file', 'VALIDATION')
      }
      if (doc.status !== 'UPLOADING') throw new HttpError(409, 'Upload already finished', 'CONFLICT')
      const body = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.from(typeof req.body === 'string' ? req.body : '')
      if (!body.length) throw new HttpError(400, 'Empty events file', 'VALIDATION')
      await app.storage.put(doc.upload.eventsKey, body, 'application/json')
      return { ok: true, key: doc.upload.eventsKey, size: body.length }
    },
  )

  app.post('/vision/scenes/:id/upload/complete', manage, async (req) => {
    const id = (req.params as { id: string }).id
    const body = parse(completeUploadSchema, req.body)
    const doc = await app.db.collection('visionScenes').findOne({ _id: id })
    if (!doc?.upload) throw new HttpError(404, 'Upload session not found', 'NOT_FOUND')
    if (doc.status !== 'UPLOADING') throw new HttpError(409, 'Upload already completed', 'CONFLICT')

    const session: MultipartSession = {
      uploadId: doc.upload.uploadId,
      key: doc.upload.key,
      contentType: doc.upload.contentType,
      mode: doc.upload.mode,
    }
    const parts =
      body.parts.length > 0
        ? body.parts
        : (doc.upload.partsCompleted as CompletedPart[]) || []
    if (!parts.length) throw new HttpError(400, 'No completed parts', 'VALIDATION')

    // Validate the events file BEFORE completing the video: a bad file leaves the upload session intact.
    const eventsFile = doc.upload.hasEvents && doc.upload.eventsKey
      ? await readEventsFile(app, doc.upload.eventsKey, doc.cameraId)
      : null

    const { size } = await app.storage.completeMultipart(session, parts)
    const head = await app.storage.head(session.key)
    const verifiedSize = head?.size ?? size
    if (Math.abs(verifiedSize - doc.upload.fileSize) > 1024 && verifiedSize < doc.upload.fileSize * 0.5) {
      // Soft check — allow slight mismatch but reject clearly truncated objects
      throw new HttpError(400, 'Uploaded object size does not match declared file size', 'SIZE_MISMATCH')
    }

    // First-part sniff already applied on local uploads; skip full-object read here.

    const stamped = new Date().toISOString()
    await app.db.collection('visionScenes').updateOne(
      { _id: id },
      {
        $set: {
          // Prepared video is final as stored: no analysis job, no worker, no re-encode.
          status: 'READY',
          progress: 100,
          progressMessage: 'Ready for Traffic',
          jobId: null,
          eventsKey: eventsFile ? doc.upload.eventsKey : null,
          eventsSceneId: eventsFile?.sceneId ?? null,
          eventCount: eventsFile ? eventsFile.events.length : null,
          error: null,
          completedAt: stamped,
          'upload.completedAt': stamped,
          'upload.verifiedSize': verifiedSize,
          updatedAt: stamped,
        },
      },
    )
    // Processing runs in the separate vision worker, so this request returns at once.
    if (doc.processRequested) await enqueueJob(app, id)

    await audit(req, {
      action: 'vision.upload.complete',
      resource: 'visionScene',
      resourceId: id,
      meta: { bytes: verifiedSize, eventCount: eventsFile ? eventsFile.events.length : 0 },
    })
    const scene = await app.db.collection('visionScenes').findOne({ _id: id })
    return { scene: presentScene(scene!) }
  })

  /** Events for Traffic playback — standard format, validated at upload complete. */
  app.get('/vision/scenes/:id/events', view, async (req) => {
    const id = (req.params as { id: string }).id
    const doc = await app.db.collection('visionScenes').findOne({ _id: id })
    if (!doc) throw new HttpError(404, 'Scene not found', 'NOT_FOUND')
    if (!doc.eventsKey) {
      return { sceneId: id, cameraId: doc.cameraId, eventsSceneId: null, events: [], source: 'recorded' as DataSource, establishesViolation: false }
    }
    const file = await readEventsFile(app, doc.eventsKey, doc.cameraId)
    return {
      sceneId: id,
      cameraId: doc.cameraId,
      eventsSceneId: file.sceneId,
      events: file.events,
      source: 'recorded' as DataSource,
      establishesViolation: false,
    }
  })

  app.post('/vision/scenes/:id/upload/abort', manage, async (req) => {
    const id = (req.params as { id: string }).id
    const doc = await app.db.collection('visionScenes').findOne({ _id: id })
    if (!doc?.upload) throw new HttpError(404, 'Upload session not found', 'NOT_FOUND')
    const session: MultipartSession = {
      uploadId: doc.upload.uploadId,
      key: doc.upload.key,
      contentType: doc.upload.contentType,
      mode: doc.upload.mode,
    }
    await app.storage.abortMultipart(session)
    await app.db.collection('visionScenes').updateOne(
      { _id: id },
      {
        $set: {
          status: 'FAILED',
          error: 'Upload aborted',
          progressMessage: 'Upload aborted',
          updatedAt: new Date().toISOString(),
        },
      },
    )
    return { ok: true }
  })

  app.post('/vision/scenes/:id/analyze', manage, async (req) => {
    const id = (req.params as { id: string }).id
    const doc = await app.db.collection('visionScenes').findOne({ _id: id })
    if (!doc) throw new HttpError(404, 'Scene not found', 'NOT_FOUND')
    if (!doc.originalVideoKey) throw new HttpError(400, 'No video uploaded', 'NO_VIDEO')
    if (doc.status === 'UPLOADING') throw new HttpError(409, 'Finish upload first', 'UPLOADING')
    const body = z
      .object({ analysisSettings: createSceneSchema.shape.analysisSettings.optional() })
      .partial()
      .parse(req.body ?? {})
    if (body.analysisSettings) {
      await app.db.collection('visionScenes').updateOne(
        { _id: id },
        {
          $set: {
            analysisSettings: { ...(doc.analysisSettings || {}), ...body.analysisSettings },
            updatedAt: new Date().toISOString(),
          },
        },
      )
    }
    const jobId = await enqueueJob(app, id)
    return { jobId, scene: presentScene(await loadScene(app, id)) }
  })

  app.delete('/vision/scenes/:id', manage, async (req) => {
    const id = (req.params as { id: string }).id
    const doc = await app.db.collection('visionScenes').findOne({ _id: id })
    if (!doc) throw new HttpError(404, 'Scene not found', 'NOT_FOUND')
    if (doc.upload?.uploadId && doc.status === 'UPLOADING') {
      try {
        await app.storage.abortMultipart({
          uploadId: doc.upload.uploadId,
          key: doc.upload.key,
          contentType: doc.upload.contentType,
          mode: doc.upload.mode,
        })
      } catch {
        /* ignore */
      }
    }
    for (const key of [
      doc.originalVideoKey,
      doc.analyzedVideoKey,
      doc.previewVideoKey,
      doc.tracksKey,
      doc.rawTracksKey,
      doc.thumbnailKey,
      doc.reportKey,
    ]) {
      if (!key) continue
      await app.storage.delete?.(key)
      await createDiskCache().delete?.(key)
    }
    await app.db.collection('visionJobs').deleteMany({ sceneId: id })
    await app.db.collection('visionScenes').deleteOne({ _id: id })
    await audit(req, {
      action: 'vision.scene.delete',
      resource: 'visionScene',
      resourceId: id,
      meta: {},
    })
    return { ok: true }
  })

  app.get('/vision/scenes/:id/media', async (req, reply) => {
    // Workers may use x-cv-token; UI uses camera:view JWT (Bearer or ?access_token= for <video src>).
    const token = req.headers['x-cv-token']
    const expected = String(process.env.CV_INGEST_TOKEN || process.env.VISION_WORKER_TOKEN || 'dev-cv-ingest-token').trim()
    const workerOk = Boolean(token && String(token) === expected)
    if (!workerOk) {
      await authorizeMediaView(app, req, reply)
      if (reply.sent) return
    }
    const id = (req.params as { id: string }).id
    let which = ((req.query as { which?: string }).which || 'original') as string
    const doc = await app.db.collection('visionScenes').findOne({ _id: id })
    if (!doc) throw new HttpError(404, 'Scene not found', 'NOT_FOUND')
    // Prefer lightweight preview for playback when available
    if (which === 'playback') {
      which = doc.previewVideoKey ? 'preview' : 'original'
    }
    const keyMap: Record<string, string | null | undefined> = {
      original: doc.originalVideoKey,
      preview: doc.previewVideoKey,
      analyzed: doc.analyzedVideoKey,
      thumbnail: doc.thumbnailKey,
      tracks: doc.tracksKey,
      raw: doc.rawTracksKey,
      report: doc.reportKey,
    }
    const key = keyMap[which]
    if (!key) throw new HttpError(404, 'Media not available', 'NOT_FOUND')

    const source = await sourceFor(app, key, which === 'original' ? doc.upload?.verifiedSize : undefined)

    // Player opt-in: redirect video bytes straight to remote storage (access was checked above).
    if (source === app.storage && (req.query as { direct?: string }).direct === '1' && (which === 'preview' || which === 'original')) {
      const signed = await app.storage.signedGetUrl(key, 3600)
      if (signed) return reply.redirect(signed, 302)
    }

    // Prefer streaming object bytes (works for both local + S3). Signed URL returned only when ?redirect=1
    if ((req.query as { redirect?: string }).redirect === '1') {
      const signed = await app.storage.signedGetUrl(key, 3600)
      if (signed) return { url: signed, mode: 's3', source: 'recorded' as DataSource }
    }

    const type =
      which === 'thumbnail'
        ? 'image/jpeg'
        : which === 'tracks' || which === 'raw' || which === 'report'
          ? 'application/json'
          : which === 'preview'
            ? 'video/mp4'
            : doc.upload?.contentType || 'video/mp4'

    // Small JSON artifacts stay buffered; video uses Range-capable streaming
    if (which === 'tracks' || which === 'raw' || which === 'report' || which === 'thumbnail') {
      const buf = await source.get(key)
      return reply.type(type).header('Cache-Control', 'private, max-age=60').send(buf)
    }

    const head = await source.head(key)
    if (!head) throw new HttpError(404, 'Media not available', 'NOT_FOUND')
    const rangeHeader = req.headers.range
    const range = parseBytesRange(typeof rangeHeader === 'string' ? rangeHeader : undefined, head.size)
    if (rangeHeader && !range) {
      return reply
        .code(416)
        .header('Content-Range', `bytes */${head.size}`)
        .send({ error: { code: 'RANGE_NOT_SATISFIABLE', message: 'Invalid Range' } })
    }

    try {
      const opened = await source.openRange(key, range)
      reply.header('Accept-Ranges', 'bytes')
      reply.header('Content-Length', String(opened.contentLength))
      reply.header('Cache-Control', 'private, max-age=120')
      reply.header('Cross-Origin-Resource-Policy', 'cross-origin')
      reply.header('Access-Control-Expose-Headers', 'Accept-Ranges, Content-Length, Content-Range, Content-Type')
      reply.type(type)
      if (opened.partial && opened.contentRange) {
        reply.code(206).header('Content-Range', opened.contentRange)
      }
      return reply.send(opened.stream)
    } catch (err) {
      if (String(err).includes('Invalid range')) {
        return reply
          .code(416)
          .header('Content-Range', `bytes */${head.size}`)
          .send({ error: { code: 'RANGE_NOT_SATISFIABLE', message: 'Invalid Range' } })
      }
      throw err
    }
  })

  /** Cameras that have finished detection: the only ones the Traffic page lists. */
  app.get('/vision/processed', view, async () => {
    const rows = await app.db
      .collection('visionScenes')
      .find({ status: 'READY', detection: { $ne: null } })
      .sort({ completedAt: -1 })
      .limit(200)
      .toArray()
    return { scenes: rows.filter((r) => r.detection && r.tracksKey).map(presentScene), source: 'recorded' as DataSource }
  })

  app.get('/vision/scenes/:id/status', view, async (req) => {
    const id = (req.params as { id: string }).id
    const doc = await app.db.collection('visionScenes').findOne({ _id: id })
    if (!doc) throw new HttpError(404, 'Scene not found', 'NOT_FOUND')
    return {
      sceneId: id,
      status: doc.status,
      progress: doc.progress ?? 0,
      message: doc.progressMessage ?? null,
      error: doc.error ?? null,
    }
  })

  app.get('/vision/scenes/:id/stats', view, async (req) => {
    const id = (req.params as { id: string }).id
    const doc = await app.db.collection('visionScenes').findOne({ _id: id })
    if (!doc?.detection) throw new HttpError(404, 'This scene has not been processed', 'NOT_PROCESSED')
    return {
      sceneId: id,
      ...(doc.detection as Record<string, unknown>),
      processing: doc.perf ?? null,
      source: 'recorded' as DataSource,
      establishesViolation: false,
    }
  })

  /** Detections visible at one playback time, with normalised boxes. */
  app.get('/vision/scenes/:id/detections', view, async (req) => {
    const id = (req.params as { id: string }).id
    const { t } = parse(z.object({ t: z.coerce.number().min(0) }), req.query)
    const doc = await app.db.collection('visionScenes').findOne({ _id: id })
    if (!doc?.tracksKey || !doc.detection) throw new HttpError(404, 'This scene has not been processed', 'NOT_PROCESSED')
    const file = JSON.parse((await app.storage.get(doc.tracksKey)).toString('utf8')) as {
      fps: number
      sample_fps: number
      tracks: Array<{
        label: string
        class: string
        status: string
        color: string
        reason: string | null
        frames: Array<{ frame: number; time_s: number; confidence: number; bbox: { x: number; y: number; w: number; h: number } }>
      }>
    }
    const half = 0.5 / (file.sample_fps || 1) + 0.001
    const detections = file.tracks.flatMap((track) => {
      const hit = track.frames.find((f) => Math.abs(f.time_s - t) <= half)
      if (!hit) return []
      return [
        {
          trackId: track.label,
          class: track.class,
          confidence: hit.confidence,
          bbox: { x: hit.bbox.x, y: hit.bbox.y, width: hit.bbox.w, height: hit.bbox.h },
          status: track.status,
          color: track.color,
          reason: track.reason,
        },
      ]
    })
    return { cameraId: doc.cameraId, timestamp: t, frameNumber: Math.round(t * file.fps), detections, source: 'recorded' as DataSource }
  })

  app.get('/vision/scenes/:id/tracks', view, async (req) => {
    const id = (req.params as { id: string }).id
    const doc = await app.db.collection('visionScenes').findOne({ _id: id })
    if (!doc?.tracksKey) throw new HttpError(404, 'Tracks not ready', 'NOT_FOUND')
    const buf = await (await sourceFor(app, doc.tracksKey)).get(doc.tracksKey)
    const tracks = JSON.parse(buf.toString('utf8'))
    return { tracks, source: 'recorded' as DataSource, establishesViolation: false }
  })

  /** Tax enrich for recognized plates — uses real registry; never invents status. */
  app.post('/vision/tax-lookup', view, async (req) => {
    const body = z
      .object({
        plates: z.array(z.string()).max(200),
        sceneId: z.string().min(4).optional(),
        cameraId: z.string().min(2).optional(),
        /** Traffic page → recorded; live stream → live. Never simulated. */
        source: z.enum(['live', 'recorded']).optional(),
      })
      .parse(req.body)

    let cameraId = body.cameraId || ''
    if (!cameraId && body.sceneId) {
      const scene = await app.db.collection('visionScenes').findOne({ _id: body.sceneId })
      cameraId = scene?.cameraId ? String(scene.cameraId) : ''
    }
    if (!cameraId) cameraId = 'cam-sayidka'
    const alertSource = body.source || 'recorded'

    const registryDocs = await app.db
      .collection('vehicles')
      .find({}, { projection: { 'plate.normalized': 1, 'plate.raw': 1 } })
      .limit(2000)
      .toArray()
    const registryPlates = registryDocs
      .map((v) => normalizePlate(String(v.plate?.normalized || v.plate?.raw || '')))
      .filter(Boolean)

    const resolvedKeys: string[] = []
    const resolution = body.plates.map((ocrPlate) => {
      const exact = normalizePlate(ocrPlate)
      const hit = resolveOcrPlateAgainstRegistry(ocrPlate, registryPlates)
      const plate = hit?.plate || exact
      if (plate) resolvedKeys.push(plate)
      return { ocrPlate, exact, plate, matchMethod: hit?.method ?? (exact && registryPlates.includes(exact) ? 'exact' : null), distance: hit?.distance ?? null }
    })

    // Drop negative/stale ANPR cache so a vehicle registered after last miss shows up immediately
    invalidateLiveRegistryCache([...body.plates, ...resolvedKeys])
    const map = await presentVehiclesLive(app.db, resolvedKeys, req.authUser!)
    const verifiedAt = new Date().toISOString()
    const alerted = new Set<string>()
    const results = resolution.map((row) => {
      const vehicle = row.plate ? map.get(row.plate) : undefined
      const taxStatus = (vehicle?.taxStatus as string | null | undefined) ?? null
      const overlayColor = taxStatusToOverlayColor(taxStatus)
      const vehicleId = vehicle ? String(vehicle.id ?? '') || null : null
      const found = Boolean(vehicle)
      // Registry-verified only: exact or unique OCR reconciliation — never invent unpaid/paid
      req.log.info(
        {
          ocrPlate: row.ocrPlate,
          normalized: row.exact || null,
          matchedPlate: found ? row.plate : null,
          matchMethod: found ? row.matchMethod : null,
          distance: row.distance,
          matchedVehicleId: vehicleId,
          taxStatus,
          overlayColor,
          found,
        },
        'vision.tax-lookup',
      )

      // Traffic / ops feed: RED → in-app checkpoint reminder (cooldown; not a violation; no external message)
      if (found && taxStatus === 'RED' && vehicleId && row.plate) {
        const key = normalizePlate(row.plate)
        if (key && !alerted.has(key) && !taxAlertOnCooldown(key)) {
          alerted.add(key)
          const plateRaw = formatPlate(row.plate)
          void maybeAlertTaxDue(app.db, {
            plateRaw,
            plateNormalized: key,
            taxStatus: 'RED',
            vehicleId,
            detectionId: randomUUID(),
            cameraId,
            source: alertSource,
            bus: app.bus,
          }).catch((err) => {
            req.log.warn({ err, plate: plateRaw }, 'traffic tax-due alert failed')
          })
        }
      }

      return {
        ocrPlate: row.ocrPlate,
        plate: found ? row.plate : row.exact,
        displayPlate: found ? formatPlate(row.plate) : formatPlate(row.ocrPlate),
        matchMethod: found ? row.matchMethod : null,
        found,
        taxStatus,
        overlayColor,
        licenseStatus: (vehicle?.licenseStatus as string | null | undefined) ?? null,
        vehicleId,
        establishesViolation: false,
        verifiedAt,
      }
    })
    return {
      results,
      taxAlertsQueued: [...alerted],
      source: alertSource,
      disclaimer: NOT_A_VIOLATION_VISION,
    }
  })

  /**
   * Real-time CCTV streaming sessions (file playback + live capture).
   * Bridges to vision-worker stream server (VISION_STREAM_URL).
   */
  app.post('/vision/sessions', view, async (req) => {
    const body = z
      .object({
        sceneId: z.string().min(4).optional(),
        cameraId: z.string().min(2).optional(),
        url: z.string().min(1).optional(),
        delay_s: z.number().min(0).max(15).optional(),
        sampleFps: z.number().min(1).max(15).optional(),
        start_s: z.number().min(0).optional(),
        end_s: z.number().min(0).optional(),
        realtime: z.boolean().optional(),
      })
      .parse(req.body)

    if (!body.sceneId && !body.url) {
      throw new HttpError(400, 'sceneId or url required', 'BAD_REQUEST')
    }
    if (body.sceneId) {
      const doc = await app.db.collection('visionScenes').findOne({ _id: body.sceneId })
      if (!doc) throw new HttpError(404, 'Scene not found', 'NOT_FOUND')
    }

    const registryDocs = await app.db
      .collection('vehicles')
      .find({}, { projection: { 'plate.normalized': 1 } })
      .limit(2000)
      .toArray()
    const registry_plates = [
      ...new Set(
        registryDocs
          .map((v) => normalizePlate(String(v.plate?.normalized || '')))
          .filter((p) => p.length >= 4),
      ),
    ]

    try {
      const res = await streamFetch('/sessions', {
        method: 'POST',
        body: JSON.stringify({
          sceneId: body.sceneId,
          url: body.url,
          delay_s: body.delay_s ?? 2,
          sampleFps: body.sampleFps ?? 2,
          start_s: body.start_s,
          end_s: body.end_s,
          realtime: body.realtime ?? true,
          registry_plates,
        }),
      })
      const json = (await res.json()) as Record<string, unknown>
      if (!res.ok) {
        throw new HttpError(res.status, String((json as any)?.error || 'Stream create failed'), 'STREAM_ERROR')
      }
      return {
        ...json,
        source: body.url && !body.sceneId ? ('live' as DataSource) : ('recorded' as DataSource),
        establishesViolation: false,
        disclaimer: NOT_A_VIOLATION_VISION,
      }
    } catch (err) {
      if (err instanceof HttpError) throw err
      throw new HttpError(503, streamUnavailableError(err).error.message, 'STREAM_UNAVAILABLE')
    }
  })

  app.post('/vision/sessions/:id/cursor', view, async (req) => {
    const id = (req.params as { id: string }).id
    const body = z.object({ mediaTime_s: z.number().min(0) }).parse(req.body)
    try {
      const res = await streamFetch(`/sessions/${id}/cursor`, {
        method: 'POST',
        body: JSON.stringify(body),
      })
      const json = await res.json()
      if (!res.ok) throw new HttpError(res.status, 'Cursor update failed', 'STREAM_ERROR')
      return json
    } catch (err) {
      if (err instanceof HttpError) throw err
      throw new HttpError(503, streamUnavailableError(err).error.message, 'STREAM_UNAVAILABLE')
    }
  })

  app.get('/vision/sessions/:id/metrics', view, async (req) => {
    const id = (req.params as { id: string }).id
    try {
      const res = await streamFetch(`/sessions/${id}/metrics`)
      const json = await res.json()
      if (!res.ok) throw new HttpError(res.status, 'Metrics unavailable', 'STREAM_ERROR')
      return json
    } catch (err) {
      if (err instanceof HttpError) throw err
      throw new HttpError(503, streamUnavailableError(err).error.message, 'STREAM_UNAVAILABLE')
    }
  })

  app.get('/vision/sessions/:id/events', view, async (req, reply) => {
    const id = (req.params as { id: string }).id
    const after = Number((req.query as { after?: string }).after || 0) || 0
    let upstream: Response
    try {
      upstream = await streamFetch(`/sessions/${id}/events?after=${after}`)
    } catch (err) {
      throw new HttpError(503, streamUnavailableError(err).error.message, 'STREAM_UNAVAILABLE')
    }
    if (!upstream.ok || !upstream.body) {
      throw new HttpError(upstream.status, 'Stream events unavailable', 'STREAM_ERROR')
    }

    reply.hijack()
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })

    const reader = upstream.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    const user = req.authUser!

    const enrichAndWrite = async (chunk: string) => {
      buffer += chunk
      const parts = buffer.split('\n\n')
      buffer = parts.pop() || ''
      for (const part of parts) {
        const lines = part.split('\n')
        let dataLine = ''
        for (const line of lines) {
          if (line.startsWith('data: ')) dataLine = line.slice(6)
        }
        if (!dataLine) {
          reply.raw.write(`${part}\n\n`)
          continue
        }
        try {
          const ev = JSON.parse(dataLine) as Record<string, unknown>
          if ((ev.type === 'plate' || ev.type === 'tax') && typeof ev.plate === 'string' && ev.plate) {
            const key = normalizePlate(String(ev.plate))
            invalidateLiveRegistryCache([key, String(ev.plate)])
            const map = await presentVehiclesLive(app.db, [key], user)
            const vehicle = map.get(key)
            const taxStatus = (vehicle?.taxStatus as string | null | undefined) ?? null
            const overlayColor = taxStatusToOverlayColor(taxStatus)
            ev.tax_status = overlayColor === 'BLUE' ? null : overlayColor
            ev.overlay_color = overlayColor
            ev.found = Boolean(vehicle)
            ev.establishes_violation = false
          }
          reply.raw.write(`data: ${JSON.stringify(ev)}\n\n`)
        } catch {
          reply.raw.write(`${part}\n\n`)
        }
      }
    }

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        await enrichAndWrite(decoder.decode(value, { stream: true }))
      }
      if (buffer) await enrichAndWrite('\n\n')
    } catch {
      /* client disconnected */
    } finally {
      try {
        reply.raw.end()
      } catch {
        /* ignore */
      }
    }
  })

  /** Compact plate list for workers — OCR lexicon / reconciliation only. */
  app.get('/vision/worker/registry-plates', async (req, reply) => {
    await authorizeWorker(app, req, reply)
    if (reply.sent) return
    const docs = await app.db
      .collection('vehicles')
      .find({}, { projection: { 'plate.normalized': 1 } })
      .limit(2000)
      .toArray()
    const plates = [
      ...new Set(docs.map((d) => normalizePlate(String(d.plate?.normalized || ''))).filter((p) => p.length >= 4)),
    ]
    return { plates, count: plates.length }
  })

  /** Worker endpoints — CV ingest token or admin JWT. */
  app.post('/vision/worker/claim', async (req, reply) => {
    const token = req.headers['x-cv-token']
    const expected = String(process.env.CV_INGEST_TOKEN || process.env.VISION_WORKER_TOKEN || 'dev-cv-ingest-token').trim()
    let workerId = 'worker'
    if (token && String(token) === expected) {
      workerId = String(req.headers['x-worker-id'] || `cv-${randomUUID().slice(0, 8)}`)
    } else {
      try {
        await requirePermission('camera:manage')(req, reply)
        if (reply.sent) return
        workerId = `user-${req.authUser!.id}`
      } catch {
        return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Worker token required' } })
      }
    }

    const stamped = new Date().toISOString()
    // Re-queue abandoned locks (no progress heartbeat within 10 minutes)
    const staleBefore = new Date(Date.now() - 10 * 60 * 1000).toISOString()
    await app.db.collection('visionJobs').updateMany(
      { status: 'running', lockedAt: { $lt: staleBefore } },
      { $set: { status: 'queued', lockedBy: null, lockedAt: null, updatedAt: stamped } },
    )

    const claimed = await app.db.collection('visionJobs').findOneAndUpdate(
      { status: 'queued' },
      {
        $set: {
          status: 'running',
          lockedBy: workerId,
          lockedAt: stamped,
          updatedAt: stamped,
          error: null,
        },
        $inc: { attempt: 1 },
      },
      { sort: { createdAt: 1 }, returnDocument: 'after' },
    )
    const doc = (claimed as { value?: Record<string, unknown> } | null)?.value ?? claimed
    if (!doc || !(doc as { _id?: string })._id) return { job: null }

    const sceneId = String((doc as { sceneId: string }).sceneId)
    const resumeFrame = (doc as { cursor?: { frame?: number } }).cursor?.frame
    await app.db.collection('visionScenes').updateOne(
      { _id: sceneId },
      {
        $set: {
          status: 'ANALYZING',
          progressMessage: resumeFrame
            ? `Worker resumed @ frame ${resumeFrame}`
            : 'Worker claimed job',
          error: null,
          updatedAt: stamped,
          ...(resumeFrame ? {} : { progress: 0 }),
        },
      },
    )
    const scene = await app.db.collection('visionScenes').findOne({ _id: sceneId })
    return {
      job: pub(doc as Record<string, unknown>),
      scene: scene ? presentScene(scene) : null,
      storageMode: app.storage.mode,
    }
  })

  app.post('/vision/worker/jobs/:id/progress', async (req, reply) => {
    await authorizeWorker(app, req, reply)
    if (reply.sent) return
    const id = (req.params as { id: string }).id
    const body = z
      .object({
        progress: z.number().min(0).max(100),
        message: z.string().max(240).optional(),
        cursor: z.record(z.any()).optional(),
        processingDevice: z.string().optional(),
      })
      .parse(req.body)
    const job = await app.db.collection('visionJobs').findOne({ _id: id })
    if (!job) throw new HttpError(404, 'Job not found', 'NOT_FOUND')
    const stamped = new Date().toISOString()
    // Refresh lock heartbeat so long CPU analyses are not stale-requeued mid-run
    await app.db.collection('visionJobs').updateOne(
      { _id: id },
      { $set: { cursor: body.cursor || job.cursor, lockedAt: stamped, updatedAt: stamped, error: null } },
    )
    await app.db.collection('visionScenes').updateOne(
      { _id: job.sceneId },
      {
        $set: {
          status: 'ANALYZING',
          progress: body.progress,
          progressMessage: body.message || 'Analyzing',
          processingDevice: body.processingDevice || undefined,
          error: null,
          updatedAt: stamped,
        },
      },
    )
    return { ok: true }
  })

  app.post('/vision/worker/jobs/:id/complete', async (req, reply) => {
    await authorizeWorker(app, req, reply)
    if (reply.sent) return
    const id = (req.params as { id: string }).id
    const body = z
      .object({
        tracksKey: z.string(),
        rawTracksKey: z.string().optional(),
        thumbnailKey: z.string().optional(),
        reportKey: z.string().optional(),
        previewVideoKey: z.string().nullable().optional(),
        analyzedVideoKey: z.string().nullable().optional(),
        duration: z.number().optional(),
        fps: z.number().optional(),
        width: z.number().optional(),
        height: z.number().optional(),
        totalVehicles: z.number().int().min(0),
        recognizedPlates: z.number().int().min(0),
        recognitionRate: z.number().min(0).max(1).nullable(),
        processingDevice: z.string(),
        perf: z.record(z.any()).optional(),
      })
      .parse(req.body)
    const job = await app.db.collection('visionJobs').findOne({ _id: id })
    if (!job) throw new HttpError(404, 'Job not found', 'NOT_FOUND')
    const stamped = new Date().toISOString()
    await app.db.collection('visionJobs').updateOne(
      { _id: id },
      { $set: { status: 'completed', lockedBy: null, lockedAt: null, updatedAt: stamped, error: null } },
    )
    await app.db.collection('visionScenes').updateOne(
      { _id: job.sceneId },
      {
        $set: {
          status: 'READY',
          progress: 100,
          progressMessage: 'Analysis complete',
          tracksKey: body.tracksKey,
          rawTracksKey: body.rawTracksKey || null,
          thumbnailKey: body.thumbnailKey || null,
          reportKey: body.reportKey || null,
          previewVideoKey: body.previewVideoKey ?? null,
          analyzedVideoKey: body.analyzedVideoKey ?? null,
          perf: body.perf ?? null,
          detection: body.perf?.by_class
            ? { total: body.totalVehicles, inspect: Number(body.perf.tracks_inspect) || 0, byClass: body.perf.by_class }
            : null,
          duration: body.duration ?? null,
          fps: body.fps ?? null,
          width: body.width ?? null,
          height: body.height ?? null,
          totalVehicles: body.totalVehicles,
          recognizedPlates: body.recognizedPlates,
          recognitionRate: body.recognitionRate,
          processingDevice: body.processingDevice,
          completedAt: stamped,
          error: null,
          updatedAt: stamped,
        },
      },
    )
    return { ok: true, establishesViolation: false }
  })

  app.post('/vision/worker/jobs/:id/fail', async (req, reply) => {
    await authorizeWorker(app, req, reply)
    if (reply.sent) return
    const id = (req.params as { id: string }).id
    const body = z.object({ error: z.string().min(1).max(2000), retry: z.boolean().optional() }).parse(req.body)
    const job = await app.db.collection('visionJobs').findOne({ _id: id })
    if (!job) throw new HttpError(404, 'Job not found', 'NOT_FOUND')
    const stamped = new Date().toISOString()
    const retry = body.retry !== false && (job.attempt || 0) < 3
    if (retry) {
      await app.db.collection('visionJobs').updateOne(
        { _id: id },
        {
          $set: {
            status: 'queued',
            lockedBy: null,
            lockedAt: null,
            error: body.error,
            updatedAt: stamped,
          },
        },
      )
      await app.db.collection('visionScenes').updateOne(
        { _id: job.sceneId },
        {
          $set: {
            status: 'QUEUED',
            progressMessage: `Retry queued: ${body.error.slice(0, 120)}`,
            error: body.error,
            updatedAt: stamped,
          },
        },
      )
    } else {
      await app.db.collection('visionJobs').updateOne(
        { _id: id },
        {
          $set: {
            status: 'failed',
            lockedBy: null,
            lockedAt: null,
            error: body.error,
            updatedAt: stamped,
          },
        },
      )
      // Do not clobber a READY scene that already has tracks (stale job cancel)
      const scene = await app.db.collection('visionScenes').findOne({ _id: job.sceneId })
      if (scene?.status === 'READY' && scene.tracksKey) {
        await app.db.collection('visionScenes').updateOne(
          { _id: job.sceneId },
          { $set: { jobId: null, updatedAt: stamped } },
        )
      } else {
        await app.db.collection('visionScenes').updateOne(
          { _id: job.sceneId },
          {
            $set: {
              status: 'FAILED',
              progressMessage: 'Analysis failed',
              error: body.error,
              updatedAt: stamped,
            },
          },
        )
      }
    }
    return { ok: true, retried: retry }
  })

  /** Worker writes result objects (JSON/JPEG) into storage — used when worker cannot share a filesystem. */
  app.put(
    '/vision/worker/objects',
    {
      // tracks.json can exceed Fastify's default ~1MB body limit
      bodyLimit: 64 * 1024 * 1024,
    },
    async (req, reply) => {
      await authorizeWorker(app, req, reply)
      if (reply.sent) return
      const key = String((req.query as { key?: string }).key || '')
      if (!key.startsWith('videos/') || key.includes('..')) {
        throw new HttpError(400, 'Invalid object key', 'VALIDATION')
      }
      const body = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.from(typeof req.body === 'string' ? req.body : '')
      if (!body.length) throw new HttpError(400, 'Empty body', 'VALIDATION')
      const contentType =
        key.endsWith('.json')
          ? 'application/json'
          : key.endsWith('.jpg') || key.endsWith('.jpeg')
            ? 'image/jpeg'
            : 'application/octet-stream'
      await app.storage.put(key, body, contentType)
      return { ok: true, key, size: body.length }
    },
  )

  /**
   * Re-attach a READY scene whose objects already exist in storage (e.g. after ephemeral
   * Mongo wipe). Verifies keys via storage.get — does not invent tracks/tax/progress.
   */
  app.post('/vision/maintenance/register-ready-scene', { preHandler: requirePermission('camera:manage') }, async (req) => {
    const body = z
      .object({
        sceneId: z.string().min(8).max(80),
        name: z.string().min(2).max(120),
        cameraId: z.string().min(2).max(64),
        cameraName: z.string().min(1).max(120).optional(),
        originalVideoKey: z.string().min(8),
        tracksKey: z.string().min(8),
        rawTracksKey: z.string().min(8).optional(),
        thumbnailKey: z.string().min(8).optional(),
        reportKey: z.string().min(8).optional(),
        previewVideoKey: z.string().min(8).optional(),
        duration: z.number().positive().optional(),
        fps: z.number().positive().optional(),
        width: z.number().int().positive().optional(),
        height: z.number().int().positive().optional(),
        processingDevice: z.enum(['cpu', 'cuda', 'auto']).optional(),
        totalVehicles: z.number().int().nonnegative().optional(),
        recognizedPlates: z.number().int().nonnegative().optional(),
        recognitionRate: z.number().min(0).max(1).optional(),
        fileName: z.string().optional(),
        fileSize: z.number().int().positive().optional(),
        analysisSettings: createSceneSchema.shape.analysisSettings.optional(),
      })
      .parse(req.body)

    if (!body.sceneId.startsWith('vscn-') || body.originalVideoKey.includes('..') || body.tracksKey.includes('..')) {
      throw new HttpError(400, 'Invalid scene or object key', 'VALIDATION')
    }

    // Fail closed if analysis artifacts are missing — never mark READY without them
    const originalHead = await app.storage.head(body.originalVideoKey)
    if (!originalHead?.size) throw new HttpError(400, 'Original video missing in storage', 'NOT_FOUND')
    const tracksBuf = await app.storage.get(body.tracksKey)
    if (!tracksBuf?.length) throw new HttpError(400, 'Tracks missing in storage', 'NOT_FOUND')
    let tracksJson: Record<string, any>
    try {
      tracksJson = JSON.parse(tracksBuf.toString('utf8'))
    } catch {
      throw new HttpError(400, 'Tracks JSON invalid', 'VALIDATION')
    }
    const trackList = Array.isArray(tracksJson.tracks) ? tracksJson.tracks : []
    if (!trackList.length) throw new HttpError(400, 'Tracks empty — refusing READY', 'VALIDATION')

    if (body.rawTracksKey) await app.storage.get(body.rawTracksKey)
    if (body.thumbnailKey) await app.storage.get(body.thumbnailKey)
    if (body.reportKey) await app.storage.get(body.reportKey)
    if (body.previewVideoKey) await app.storage.head(body.previewVideoKey)

    const stamped = new Date().toISOString()
    const stats = tracksJson.stats || {}
    const meta = {
      duration: body.duration ?? tracksJson.duration_s ?? null,
      fps: body.fps ?? tracksJson.fps ?? null,
      width: body.width ?? tracksJson.width ?? null,
      height: body.height ?? tracksJson.height ?? null,
      totalVehicles: body.totalVehicles ?? stats.tracks_total ?? trackList.length,
      recognizedPlates: body.recognizedPlates ?? stats.tracks_with_plate ?? 0,
      recognitionRate:
        body.recognitionRate ??
        stats.plate_success_rate ??
        (trackList.length ? (stats.tracks_with_plate || 0) / trackList.length : null),
      processingDevice: body.processingDevice ?? tracksJson.models?.device ?? 'cpu',
      perf: tracksJson.perf || null,
    }

    const existing = await app.db.collection('visionScenes').findOne({ _id: body.sceneId })
    const doc = {
      _id: body.sceneId,
      name: body.name.trim(),
      cameraId: body.cameraId,
      cameraName: cameraLabel(body.cameraId, body.cameraName),
      originalVideoKey: body.originalVideoKey,
      analyzedVideoKey: null,
      previewVideoKey: body.previewVideoKey || existing?.previewVideoKey || null,
      tracksKey: body.tracksKey,
      rawTracksKey: body.rawTracksKey || null,
      thumbnailKey: body.thumbnailKey || null,
      reportKey: body.reportKey || null,
      status: 'READY',
      progress: 100,
      progressMessage: 'Analysis complete',
      ...meta,
      source: 'recorded' as DataSource,
      establishesViolation: false,
      analysisSettings: body.analysisSettings || {
        vehicleModel: 'yolo11n',
        plateModel: 'crop-ocr',
        ocrEngine: 'easyocr',
        confThreshold: 0.35,
        tracker: 'bytetrack',
        stabilize: false,
        device: 'cpu',
        sampleFps: 3,
        inferenceBackend: 'onnx',
        imgsz: 512,
      },
      upload: {
        uploadId: existing?.upload?.uploadId || 'restored',
        key: body.originalVideoKey,
        contentType: 'video/mp4',
        mode: app.storage.mode,
        fileName: body.fileName || 'restored.mp4',
        fileSize: body.fileSize || originalHead.size,
        partSize: VISION_PART_SIZE,
        partCount: 1,
        partsCompleted: [],
        bytesReceived: body.fileSize || originalHead.size,
        createdAt: existing?.createdAt || stamped,
        completedAt: stamped,
        verifiedSize: body.fileSize || originalHead.size,
      },
      jobId: null,
      error: null,
      createdBy: req.authUser!.id,
      createdAt: existing?.createdAt || stamped,
      updatedAt: stamped,
      completedAt: stamped,
    }

    await app.db.collection('visionScenes').replaceOne({ _id: body.sceneId }, doc, { upsert: true })
    await audit(req, {
      action: 'vision.scene.register_ready',
      resource: 'visionScene',
      resourceId: body.sceneId,
      meta: { restored: Boolean(existing), totalVehicles: meta.totalVehicles },
    })
    return { scene: presentScene(await loadScene(app, body.sceneId)) }
  })

  /** Cleanup abandoned multipart uploads older than 24h. */
  app.post('/vision/maintenance/cleanup-uploads', { preHandler: requirePermission('system:manage') }, async () => {
    const cutoff = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
    const stale = await app.db
      .collection('visionScenes')
      .find({ status: 'UPLOADING', createdAt: { $lt: cutoff } })
      .toArray()
    let aborted = 0
    for (const doc of stale) {
      if (doc.upload?.uploadId) {
        try {
          await app.storage.abortMultipart({
            uploadId: doc.upload.uploadId,
            key: doc.upload.key,
            contentType: doc.upload.contentType,
            mode: doc.upload.mode,
          })
          aborted += 1
        } catch {
          /* ignore */
        }
      }
      await app.db.collection('visionScenes').updateOne(
        { _id: doc._id },
        {
          $set: {
            status: 'FAILED',
            error: 'Abandoned upload cleaned up',
            updatedAt: new Date().toISOString(),
          },
        },
      )
    }
    return { aborted, scanned: stale.length }
  })
}

async function authorizeWorker(app: FastifyInstance, req: any, reply: any) {
  const token = req.headers['x-cv-token']
  const expected = String(process.env.CV_INGEST_TOKEN || process.env.VISION_WORKER_TOKEN || 'dev-cv-ingest-token').trim()
  if (token && String(token) === expected) return
  await requirePermission('camera:manage')(req, reply)
}

/** Bearer header or ?access_token= — required for native <video src> Range requests. */
export async function authorizeMediaView(app: FastifyInstance, req: any, reply: any) {
  const q = (req.query as { access_token?: string }).access_token
  const header = req.headers.authorization
  const raw =
    (typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : null) ||
    (typeof q === 'string' && q.trim() ? q.trim() : null)
  if (!raw) {
    return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Sign in required' } })
  }
  try {
    const payload = app.jwt.verify(raw) as { sub: string; mfa?: boolean; sv?: number }
    if (payload.mfa) {
      return reply.code(401).send({ error: { code: 'MFA_REQUIRED', message: 'Finish verification' } })
    }
    const doc = await app.db.collection('users').findOne({ _id: payload.sub })
    if (!doc || doc.disabled || (doc.sessionVersion ?? 0) !== (payload.sv ?? 0)) {
      return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Account disabled' } })
    }
    const user = toAuthUser(doc)
    if (!hasPermission(user.role, 'camera:view')) {
      return reply.code(403).send({ error: { code: 'FORBIDDEN', message: 'You do not have access to this.' } })
    }
    req.authUser = user
  } catch {
    return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Session expired' } })
  }
}
