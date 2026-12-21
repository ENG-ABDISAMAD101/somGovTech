import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, before, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'

process.env.NODE_ENV = 'test'
process.env.JWT_SECRET = 'test-secret-test-secret'
process.env.CV_INGEST_TOKEN = 'test-cv-token'
process.env.TRAFFIC_SIMULATOR = 'false'
process.env.OPENROUTER_API_KEY = ''

import { makePng } from './__fixtures__/png'
import { sha256Hex } from './cv-frames'

const { buildApp } = await import('./app')

let app: FastifyInstance
/** Read after buildApp: loadRootEnv may replace the token from the repo .env. Never printed. */
let TOKEN = ''

const here = path.dirname(fileURLToPath(import.meta.url))
const JPEG = fs.readFileSync(path.join(here, '__fixtures__', 'cv-frame-sample.jpg'))

// Unique per run, so records from earlier runs never collide with this one.
const SIM = `sim-${randomUUID().slice(0, 8)}`
const CAM = 'cam-cctv-01'

// Each default frame gets distinct bytes (PNG width varies), so the same-camera content check
// does not treat unrelated test uploads as duplicates.
let pngCounter = 0
function uniquePng() {
  pngCounter += 1
  return makePng(64 + pngCounter, 64)
}

function framePayload(overrides: Record<string, unknown> = {}, bytes: Buffer = uniquePng()) {
  return {
    simulationId: SIM,
    cameraId: CAM,
    frameId: `f-${randomUUID().slice(0, 8)}`,
    capturedAt: new Date().toISOString(),
    imageBase64: bytes.toString('base64'),
    sha256: sha256Hex(bytes),
    source: 'simulated',
    ...overrides,
  }
}

/** Pass null to send no token at all (an explicit undefined would fall back to the real token). */
function postFrame(payload: Record<string, unknown>, token: string | null = TOKEN) {
  return app.inject({
    method: 'POST',
    url: '/cv/frames',
    headers: token === null ? {} : { 'x-cv-token': token },
    payload,
  })
}

describe('CV frame pipeline', () => {
  before(async () => {
    app = await buildApp()
    TOKEN = process.env.CV_INGEST_TOKEN || ''
  })
  after(async () => {
    await app.close()
  })

  describe('authentication', () => {
    it('rejects frame upload without a token', async () => {
      const res = await postFrame(framePayload(), null)
      assert.equal(res.statusCode, 401)
    })

    it('rejects frame upload with a wrong token', async () => {
      const res = await postFrame(framePayload(), 'definitely-wrong')
      assert.equal(res.statusCode, 401)
    })

    it('rejects heartbeat and job claim without a token', async () => {
      const hb = await app.inject({
        method: 'POST',
        url: '/cv/workers/heartbeat',
        payload: { workerId: 'kaggle-x', kind: 'kaggle' },
      })
      assert.equal(hb.statusCode, 401)
      const claim = await app.inject({ method: 'POST', url: '/cv/jobs/claim', payload: { workerId: 'kaggle-x' } })
      assert.equal(claim.statusCode, 401)
    })

    it('keeps the dashboard status endpoint behind a user permission', async () => {
      const res = await app.inject({ method: 'GET', url: '/cv/status' })
      assert.equal(res.statusCode, 401)
    })

    it('keeps the existing vision worker route working with the same token', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/vision/worker/registry-plates',
        headers: { 'x-cv-token': TOKEN },
      })
      assert.equal(res.statusCode, 200)
    })
  })

  describe('frame upload', () => {
    it('stores a valid JPEG frame as a simulated job', async () => {
      const payload = framePayload({ cameraId: `cam-jpg-${randomUUID().slice(0, 6)}` }, JPEG)
      const res = await postFrame(payload)
      assert.equal(res.statusCode, 201, res.body)
      const body = res.json()
      assert.equal(body.duplicate, false)
      assert.equal(body.status, 'queued')
      assert.equal(body.mime, 'image/jpeg')
      assert.equal(body.source, 'simulated')
      assert.ok(body.jobId)
    })

    it('stores a valid PNG frame', async () => {
      const png = makePng(320, 180)
      const res = await postFrame(framePayload({ width: 320, height: 180 }, png))
      assert.equal(res.statusCode, 201, res.body)
      assert.equal(res.json().mime, 'image/png')
    })

    it('reports a repeat of the same frameId and bytes as a duplicate, without a new job', async () => {
      const payload = framePayload()
      const first = await postFrame(payload)
      assert.equal(first.statusCode, 201)
      const again = await postFrame(payload)
      assert.equal(again.statusCode, 200)
      assert.equal(again.json().duplicate, true)
      assert.equal(again.json().jobId, first.json().jobId)
    })

    it('rejects a reused frameId with different content', async () => {
      const payload = framePayload()
      assert.equal((await postFrame(payload)).statusCode, 201)
      const other = makePng(64, 64)
      const res = await postFrame({ ...payload, imageBase64: other.toString('base64'), sha256: sha256Hex(other) })
      assert.equal(res.statusCode, 409)
      assert.equal(res.json().error.code, 'FRAME_ID_CONFLICT')
    })

    it('flags identical bytes under a new frameId for the same camera as a duplicate', async () => {
      const bytes = uniquePng()
      const first = framePayload({}, bytes)
      assert.equal((await postFrame(first)).statusCode, 201)
      const res = await postFrame(framePayload({}, bytes))
      assert.equal(res.statusCode, 200)
      assert.equal(res.json().duplicate, true)
      assert.match(res.json().reason, /identical image/)
    })

    it('rejects a hash that does not match the bytes', async () => {
      const res = await postFrame(framePayload({ sha256: 'b'.repeat(64) }))
      assert.equal(res.statusCode, 400)
      assert.equal(res.json().error.code, 'HASH_MISMATCH')
    })

    it('rejects a non-image payload', async () => {
      const text = Buffer.from('this is plain text, not a frame')
      const res = await postFrame(framePayload({ imageBase64: text.toString('base64'), sha256: sha256Hex(text) }))
      assert.equal(res.statusCode, 400)
      assert.equal(res.json().error.code, 'IMAGE_TYPE_UNSUPPORTED')
    })

    it('rejects a truncated JPEG', async () => {
      const cut = JPEG.subarray(0, JPEG.length - 40)
      const res = await postFrame(framePayload({ imageBase64: cut.toString('base64'), sha256: sha256Hex(cut) }))
      assert.equal(res.statusCode, 400)
      assert.equal(res.json().error.code, 'IMAGE_TRUNCATED')
    })

    it('rejects a frame whose declared size does not match the header', async () => {
      const res = await postFrame(framePayload({ width: 999, height: 999 }))
      assert.equal(res.statusCode, 400)
      assert.equal(res.json().error.code, 'IMAGE_DIMENSIONS')
    })

    it('rejects a frame that is not labelled simulated', async () => {
      const res = await postFrame(framePayload({ source: 'live' }))
      assert.equal(res.statusCode, 400)
      assert.equal(res.json().error.code, 'INVALID_SOURCE')
    })

    it('rejects a frame over the size limit', async () => {
      const big = Buffer.concat([JPEG, Buffer.alloc(5 * 1024 * 1024, 0)])
      const res = await postFrame(framePayload({ imageBase64: big.toString('base64'), sha256: sha256Hex(big) }))
      assert.equal(res.statusCode, 413, res.body)
    })
  })

  describe('worker heartbeat', () => {
    const workerId = `kaggle-${randomUUID().slice(0, 6)}`

    it('records a heartbeat and returns the time it was stored', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/cv/workers/heartbeat',
        headers: { 'x-cv-token': TOKEN },
        payload: { workerId, kind: 'kaggle', gpuName: 'Tesla T4', vramUsedMb: 2048, vramTotalMb: 15360, queueDepth: 0 },
      })
      assert.equal(res.statusCode, 200, res.body)
      assert.equal(res.json().workerId, workerId)
      assert.ok(res.json().lastHeartbeat)
    })

    it('updates the same worker on the next heartbeat instead of adding a row', async () => {
      const send = () =>
        app.inject({
          method: 'POST',
          url: '/cv/workers/heartbeat',
          headers: { 'x-cv-token': TOKEN },
          payload: { workerId, kind: 'kaggle', queueDepth: 3 },
        })
      assert.equal((await send()).statusCode, 200)
      assert.equal((await send()).statusCode, 200)
      const count = await app.db.collection<any>('cvWorkers').countDocuments({ _id: workerId })
      assert.equal(count, 1)
    })

    it('rejects a heartbeat with an unknown worker kind or extra fields', async () => {
      const badKind = await app.inject({
        method: 'POST',
        url: '/cv/workers/heartbeat',
        headers: { 'x-cv-token': TOKEN },
        payload: { workerId, kind: 'mainframe' },
      })
      assert.equal(badKind.statusCode, 400)
      const extra = await app.inject({
        method: 'POST',
        url: '/cv/workers/heartbeat',
        headers: { 'x-cv-token': TOKEN },
        payload: { workerId, kind: 'kaggle', password: 'x' },
      })
      assert.equal(extra.statusCode, 400)
    })
  })

  describe('job lifecycle and result validation', () => {
    const workerId = `kaggle-${randomUUID().slice(0, 6)}`
    const otherWorker = `colab-${randomUUID().slice(0, 6)}`
    let jobId = ''
    let lifecyclePayload: Record<string, unknown> = {}
    const cropHash = 'c'.repeat(64)

    const LIFE = `sim-life-${randomUUID().slice(0, 6)}`
    const FAILSIM = `sim-fail-${randomUUID().slice(0, 6)}`

    async function claim(id: string, simulationId = LIFE) {
      const res = await app.inject({
        method: 'POST',
        url: '/cv/jobs/claim',
        headers: { 'x-cv-token': TOKEN },
        payload: { workerId: id, simulationId },
      })
      assert.equal(res.statusCode, 200, res.body)
      return res.json().job
    }

    before(async () => {
      lifecyclePayload = framePayload({ simulationId: LIFE })
      const frame = await postFrame(lifecyclePayload)
      assert.equal(frame.statusCode, 201, frame.body)
      jobId = frame.json().jobId
    })

    it('claims a queued job with its frame metadata and image path', async () => {
      const job = await claim(workerId)
      assert.ok(job, 'expected a queued job')
      assert.equal(job.frameId.startsWith('f-'), true)
      assert.equal(job.simulationId, LIFE)
      assert.equal(job.source, 'simulated')
      assert.match(job.imagePath, /^\/cv\/jobs\/[^/]+\/image$/)
    })

    it('returns the stored image only to the worker holding the lease', async () => {
      const job = await app.db.collection<any>('cvJobs').findOne({ _id: jobId })
      assert.equal(job.workerId, workerId)
      const ok = await app.inject({
        method: 'GET',
        url: `/cv/jobs/${jobId}/image`,
        headers: { 'x-cv-token': TOKEN, 'x-worker-id': workerId },
      })
      assert.equal(ok.statusCode, 200)
      assert.equal(sha256Hex(ok.rawPayload), lifecyclePayload.sha256)
      const wrong = await app.inject({
        method: 'GET',
        url: `/cv/jobs/${jobId}/image`,
        headers: { 'x-cv-token': TOKEN, 'x-worker-id': otherWorker },
      })
      assert.equal(wrong.statusCode, 409)
    })

    it('rejects a result that carries ground-truth fields', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/cv/jobs/${jobId}/result`,
        headers: { 'x-cv-token': TOKEN },
        payload: {
          workerId,
          inputSource: 'rgb-crop',
          plateReads: [{ recognizedPlate: 'MOG-1234', ocrConfidence: 0.99, ocrStatus: 'OK', cropSha256: cropHash, groundTruthPlate: 'MOG-1234' }],
        },
      })
      assert.equal(res.statusCode, 400)
      assert.equal(res.json().error.code, 'GROUND_TRUTH_REJECTED')
    })

    it('rejects a result that is not from the RGB crop', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/cv/jobs/${jobId}/result`,
        headers: { 'x-cv-token': TOKEN },
        payload: { workerId, inputSource: 'ground-truth', plateReads: [] },
      })
      assert.equal(res.statusCode, 400)
    })

    it('rejects a plate read without OCR confidence', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/cv/jobs/${jobId}/result`,
        headers: { 'x-cv-token': TOKEN },
        payload: {
          workerId,
          inputSource: 'rgb-crop',
          plateReads: [{ recognizedPlate: 'MOG-1234', ocrStatus: 'OK', cropSha256: cropHash }],
        },
      })
      assert.equal(res.statusCode, 400)
    })

    it('rejects a plate read without a crop hash', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/cv/jobs/${jobId}/result`,
        headers: { 'x-cv-token': TOKEN },
        payload: {
          workerId,
          inputSource: 'rgb-crop',
          plateReads: [{ recognizedPlate: 'MOG-1234', ocrConfidence: 0.9, ocrStatus: 'OK' }],
        },
      })
      assert.equal(res.statusCode, 400)
    })

    it('refuses a result from a worker that does not hold the lease', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/cv/jobs/${jobId}/result`,
        headers: { 'x-cv-token': TOKEN },
        payload: { workerId: otherWorker, inputSource: 'rgb-crop', plateReads: [] },
      })
      assert.equal(res.statusCode, 409)
      assert.equal(res.json().error.code, 'LEASE_LOST')
    })

    it('stores a valid result as simulated, with plate_ocr_status BLOCKED', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/cv/jobs/${jobId}/result`,
        headers: { 'x-cv-token': TOKEN },
        payload: {
          workerId,
          inputSource: 'rgb-crop',
          detections: [{ class: 'car', confidence: 0.91, bbox: [10, 20, 200, 180] }],
          plateReads: [
            { recognizedPlate: 'MOG-1234', ocrConfidence: 0.42, ocrStatus: 'OK', cropSha256: cropHash },
            { ocrConfidence: 0.1, ocrStatus: 'UNREADABLE', cropSha256: 'd'.repeat(64) },
          ],
          latenciesMs: { detect: 12, ocr: 30 },
        },
      })
      assert.equal(res.statusCode, 200, res.body)
      assert.equal(res.json().plateOcrStatus, 'BLOCKED')
      assert.equal(res.json().plateReads, 2)
      const reads = await app.db.collection<any>('cvPlateReads').find({ jobId }).toArray()
      assert.equal(reads.length, 2)
      for (const read of reads) {
        assert.equal(read.source, 'simulated')
        assert.equal(read.plateOcrStatus, 'BLOCKED')
        assert.equal(read.inputSource, 'rgb-crop')
      }
      const low = reads.find((r) => r.recognizedPlate === 'MOG-1234')
      assert.equal(low.ocrStatus, 'LOW_CONFIDENCE', 'OK read below threshold must be downgraded')
    })

    it('treats a repeated result for a finished job as a duplicate', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/cv/jobs/${jobId}/result`,
        headers: { 'x-cv-token': TOKEN },
        payload: { workerId, inputSource: 'rgb-crop', plateReads: [] },
      })
      assert.equal(res.statusCode, 200)
      assert.equal(res.json().duplicate, true)
    })

    it('requeues a failed job and then marks it failed after the attempt limit', async () => {
      const failWorker = `kaggle-f-${randomUUID().slice(0, 6)}`
      const created = await postFrame(framePayload({ simulationId: FAILSIM }))
      const id = created.json().jobId
      for (let attempt = 1; attempt <= 3; attempt++) {
        const job = await claim(failWorker, FAILSIM)
        assert.equal(job.id, id, `attempt ${attempt} should claim the same job`)
        const res = await app.inject({
          method: 'POST',
          url: `/cv/jobs/${id}/fail`,
          headers: { 'x-cv-token': TOKEN },
          payload: { workerId: failWorker, error: 'OCR crashed' },
        })
        assert.equal(res.statusCode, 200)
        assert.equal(res.json().status, attempt < 3 ? 'queued' : 'failed')
      }
    })

    it('refuses the dashboard queue counts without a signed-in user', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/cv/status',
        headers: { authorization: 'Bearer invalid' },
      })
      // Route needs a signed-in user; the unauthenticated request must be refused.
      assert.equal(res.statusCode, 401)
    })
  })
})
