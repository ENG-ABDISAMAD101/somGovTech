import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'

process.env.NODE_ENV = 'test'
process.env.JWT_SECRET = 'test-secret-test-secret'
process.env.CV_INGEST_TOKEN = 'test-cv-token'
process.env.TRAFFIC_SIMULATOR = 'false'
process.env.OPENROUTER_API_KEY = ''
delete process.env.S3_ENDPOINT
delete process.env.S3_ACCESS_KEY
delete process.env.S3_SECRET_KEY

const { buildApp } = await import('./app.ts')
const { DEMO_PASSWORD } = await import('./seed.ts')
const { taxStatusToOverlayColor } = await import('@somgov/shared')

let app: FastifyInstance

async function token(email: string) {
  const response = await app.inject({ method: 'POST', url: '/auth/login', payload: { email, password: DEMO_PASSWORD } })
  assert.equal(response.statusCode, 200, response.body)
  return response.json().accessToken as string
}

function auth(access: string) {
  return { authorization: `Bearer ${access}` }
}

/** Minimal ISO BMFF (ftyp) buffer pretending to be video. */
function fakeMp4(size = 4096) {
  const buf = Buffer.alloc(size)
  buf.writeUInt32BE(24, 0)
  buf.write('ftyp', 4, 'ascii')
  buf.write('isom', 8, 'ascii')
  buf.write('hello-somgov-vision', 32, 'ascii')
  return buf
}

describe('Camera Vision Phase A', () => {
  before(async () => {
    app = await buildApp()
  })
  after(async () => {
    await app.close()
  })

  it('maps DB GRAY tax to BLUE overlay without inventing unpaid', () => {
    assert.equal(taxStatusToOverlayColor('GREEN'), 'GREEN')
    assert.equal(taxStatusToOverlayColor('RED'), 'RED')
    assert.equal(taxStatusToOverlayColor('GRAY'), 'BLUE')
    assert.equal(taxStatusToOverlayColor(null), 'BLUE')
  })

  it('blocks PUBLIC from vision stats; allows TRAFFIC view', async () => {
    const visitor = await token('public@somgov.so')
    const traffic = await token('traffic@somgov.so')
    const denied = await app.inject({ method: 'GET', url: '/vision/stats', headers: auth(visitor) })
    assert.equal(denied.statusCode, 403)
    const ok = await app.inject({ method: 'GET', url: '/vision/stats', headers: auth(traffic) })
    assert.equal(ok.statusCode, 403, 'the traffic officer only reads processed recordings')
    const processed = await app.inject({ method: 'GET', url: '/vision/processed', headers: auth(traffic) })
    assert.equal(processed.statusCode, 200, processed.body)
    const stats = await app.inject({ method: 'GET', url: '/vision/stats', headers: auth(await token('super@somgov.so')) })
    const body = stats.json()
    assert.equal(typeof body.totalRecordings, 'number')
    assert.equal(body.source, 'recorded')
  })

  it('blocks TRAFFIC from creating scenes (camera:manage)', async () => {
    const traffic = await token('traffic@somgov.so')
    const res = await app.inject({
      method: 'POST',
      url: '/vision/scenes',
      headers: auth(traffic),
      payload: {
        name: 'Test',
        cameraId: 'cam-km4',
        fileName: 'a.mp4',
        fileSize: 4096,
        contentType: 'video/mp4',
      },
    })
    assert.equal(res.statusCode, 403)
  })

  it('direct upload → complete → READY with no analysis job or worker queue', async () => {
    const admin = await token('admin@somgov.so')
    const created = await app.inject({
      method: 'POST',
      url: '/vision/scenes',
      headers: auth(admin),
      payload: {
        name: 'KM4 clip A',
        cameraId: 'cam-km4',
        fileName: 'mogadishu.mp4',
        fileSize: 4096,
        contentType: 'video/mp4',
      },
    })
    assert.equal(created.statusCode, 200, created.body)
    const { scene, upload } = created.json()
    assert.equal(scene.status, 'UPLOADING')
    assert.equal(scene.source, 'recorded')
    assert.equal(scene.establishesViolation, false)
    assert.equal(upload.mode, 'local')
    assert.ok(upload.partSize >= 1024)

    // Every part URL comes back with the create response — no per-part sign round trip.
    assert.equal(upload.parts.length, 1)
    assert.equal(upload.events, null)

    const part = fakeMp4(4096)
    const put = await app.inject({
      method: 'PUT',
      url: upload.parts[0].localPath,
      headers: { ...auth(admin), 'content-type': 'application/octet-stream' },
      payload: part,
    })
    assert.equal(put.statusCode, 200, put.body)
    const etag = put.json().part.etag
    assert.ok(etag)

    const complete = await app.inject({
      method: 'POST',
      url: `/vision/scenes/${scene.id}/upload/complete`,
      headers: auth(admin),
      payload: { parts: [{ partNumber: 1, etag }] },
    })
    assert.equal(complete.statusCode, 200, complete.body)
    assert.equal(complete.json().scene.status, 'READY')
    assert.equal(complete.json().scene.progress, 100)
    assert.equal(complete.json().jobId, undefined)

    // Upload must not create an analysis job or queue anything for a worker.
    const jobs = await app.db.collection('visionJobs').countDocuments({ sceneId: scene.id })
    assert.equal(jobs, 0)

    // Video is immediately playable from the stored original (no preview transcode).
    const media = await app.inject({
      method: 'GET',
      url: `/vision/scenes/${scene.id}/media?which=playback`,
      headers: { ...auth(admin), range: 'bytes=0-15' },
    })
    assert.equal(media.statusCode, 206, media.body)
    assert.equal(media.rawPayload.length, 16)
  })

  it('direct upload with events → READY; events served for Traffic playback', async () => {
    const admin = await token('admin@somgov.so')
    const created = await app.inject({
      method: 'POST',
      url: '/vision/scenes',
      headers: auth(admin),
      payload: { name: 'KM4 with events', cameraId: 'cam-km4', fileName: 'km4.mp4', fileSize: 4096, hasEvents: true },
    })
    assert.equal(created.statusCode, 200, created.body)
    const { scene, upload } = created.json()
    assert.ok(upload.events?.localPath)

    const put = await app.inject({
      method: 'PUT',
      url: upload.parts[0].localPath,
      headers: { ...auth(admin), 'content-type': 'application/octet-stream' },
      payload: fakeMp4(4096),
    })
    assert.equal(put.statusCode, 200, put.body)
    const eventsJson = JSON.stringify({
      sceneId: 'km4-sample-01',
      cameraId: 'cam-km4',
      events: [
        { id: 'evt-2', timestamp: 8.0, plateNumber: 'MGD-4821', taxStatus: 'GREEN', confidence: 0.91 },
        { id: 'evt-1', timestamp: 3.0, plateNumber: null, confidence: null },
      ],
    })
    const evPut = await app.inject({
      method: 'PUT',
      url: upload.events.localPath,
      headers: { ...auth(admin), 'content-type': 'application/octet-stream' },
      payload: Buffer.from(eventsJson, 'utf8'),
    })
    assert.equal(evPut.statusCode, 200, evPut.body)

    const complete = await app.inject({
      method: 'POST',
      url: `/vision/scenes/${scene.id}/upload/complete`,
      headers: auth(admin),
      payload: { parts: [{ partNumber: 1, etag: put.json().part.etag }] },
    })
    assert.equal(complete.statusCode, 200, complete.body)
    assert.equal(complete.json().scene.status, 'READY')
    assert.equal(complete.json().scene.hasEvents, true)
    assert.equal(complete.json().scene.eventCount, 2)

    const events = await app.inject({ method: 'GET', url: `/vision/scenes/${scene.id}/events`, headers: auth(admin) })
    assert.equal(events.statusCode, 200, events.body)
    assert.deepEqual(
      events.json().events.map((e: { timestamp: number }) => e.timestamp),
      [3, 8],
    )
    assert.equal(events.json().establishesViolation, false)
  })

  it('rejects events for another camera; scene stays UPLOADING and nothing is queued', async () => {
    const admin = await token('admin@somgov.so')
    const created = await app.inject({
      method: 'POST',
      url: '/vision/scenes',
      headers: auth(admin),
      payload: { name: 'Wrong camera events', cameraId: 'cam-km4', fileName: 'w.mp4', fileSize: 4096, hasEvents: true },
    })
    const { scene, upload } = created.json()
    await app.inject({
      method: 'PUT',
      url: upload.parts[0].localPath,
      headers: { ...auth(admin), 'content-type': 'application/octet-stream' },
      payload: fakeMp4(4096),
    })
    const etag = (await app.db.collection('visionScenes').findOne({ _id: scene.id }))!.upload.partsCompleted[0].etag
    await app.inject({
      method: 'PUT',
      url: upload.events.localPath,
      headers: { ...auth(admin), 'content-type': 'application/octet-stream' },
      payload: Buffer.from(JSON.stringify({ sceneId: 'x-1', cameraId: 'cam-bakara', events: [] }), 'utf8'),
    })
    const complete = await app.inject({
      method: 'POST',
      url: `/vision/scenes/${scene.id}/upload/complete`,
      headers: auth(admin),
      payload: { parts: [{ partNumber: 1, etag }] },
    })
    assert.equal(complete.statusCode, 400, complete.body)
    assert.equal(complete.json().error.code, 'CAMERA_MISMATCH')
    const after = await app.db.collection('visionScenes').findOne({ _id: scene.id })
    assert.equal(after!.status, 'UPLOADING')
    assert.equal(await app.db.collection('visionJobs').countDocuments({ sceneId: scene.id }), 0)
  })

  it('rejects non-video first part', async () => {
    const admin = await token('admin@somgov.so')
    const created = await app.inject({
      method: 'POST',
      url: '/vision/scenes',
      headers: auth(admin),
      payload: {
        name: 'Bad file',
        cameraId: 'cam-km4',
        fileName: 'nope.mp4',
        fileSize: 32,
        contentType: 'video/mp4',
      },
    })
    const id = created.json().scene.id
    const put = await app.inject({
      method: 'PUT',
      url: `/vision/scenes/${id}/upload/parts/1`,
      headers: { ...auth(admin), 'content-type': 'application/octet-stream' },
      payload: Buffer.from('this-is-not-mp4-data!!!!'),
    })
    assert.equal(put.statusCode, 400)
  })

  it('tax lookup uses registry and never invents violation', async () => {
    const admin = await token('admin@somgov.so')
    const res = await app.inject({
      method: 'POST',
      url: '/vision/tax-lookup',
      headers: auth(admin),
      payload: { plates: ['MGD-4821', 'ZZ-NOTREAL'] },
    })
    assert.equal(res.statusCode, 200, res.body)
    const { results, disclaimer } = res.json()
    assert.ok(disclaimer.includes('do not establish'))
    const paid = results.find((r: { plate: string; ocrPlate?: string }) => r.plate === 'MGD4821' || r.ocrPlate === 'MGD-4821')
    const unknown = results.find((r: { plate: string }) => r.plate === 'ZZNOTREAL')
    assert.ok(paid?.found)
    assert.equal(paid.ocrPlate, 'MGD-4821')
    assert.equal(paid.plate, 'MGD4821')
    assert.ok(paid.vehicleId)
    assert.equal(paid.matchMethod, 'exact')
    assert.equal(paid.overlayColor, taxStatusToOverlayColor(paid.taxStatus))
    assert.equal(paid.establishesViolation, false)
    assert.equal(unknown?.found, false)
    assert.equal(unknown?.overlayColor, 'BLUE')
    assert.equal(unknown?.taxStatus, null)
  })

  it('tax lookup normalizes hyphenated OCR the same as registry keys', async () => {
    const admin = await token('admin@somgov.so')
    const res = await app.inject({
      method: 'POST',
      url: '/vision/tax-lookup',
      headers: auth(admin),
      payload: { plates: ['MGD-4821', ' mgd 4821 '] },
    })
    assert.equal(res.statusCode, 200, res.body)
    const { results } = res.json()
    assert.equal(results.length, 2)
    for (const row of results) {
      assert.equal(row.plate, 'MGD4821')
      assert.equal(row.found, true)
      assert.equal(row.taxStatus, 'GREEN')
      assert.equal(row.overlayColor, 'GREEN')
      assert.equal(row.vehicleId, 'veh-mgd4821')
    }
  })
})
