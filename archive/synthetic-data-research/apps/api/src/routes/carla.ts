import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { hasPermission, normalizePlate, sourceSchema } from '@somgov/shared'
import { currentLicense, presentVehiclesLive, rollupTax } from '../domain'
import { requirePermission } from '../guard'
import { HttpError } from '../http'
import { ingestDetection } from '../mobility'

const cvToken = () => process.env.CV_INGEST_TOKEN || ''

function assertCvToken(header: string | undefined) {
  const expected = String(cvToken() || 'dev-cv-ingest-token').trim()
  const got = String(header || '').trim()
  return Boolean(expected && got && got === expected)
}

/** Combined dashboard status — tax and licence stay separate fields. */
function displayStatus(input: {
  ocrStatus?: string
  taxStatus: string | null
  licenseStatus: string | null
  registry: string | null
}) {
  const conditions: string[] = []
  if (input.ocrStatus === 'UNREADABLE' || input.ocrStatus === 'LOW_CONFIDENCE') {
    return {
      displayStatus: input.ocrStatus,
      color: 'gray',
      conditions: [input.ocrStatus],
      taxStatus: input.taxStatus,
      licenseStatus: input.licenseStatus,
    }
  }
  if (!input.taxStatus && input.registry !== 'matched') {
    return {
      displayStatus: 'NOT_REGISTERED',
      color: 'gray',
      conditions: ['NOT_REGISTERED'],
      taxStatus: 'GRAY',
      licenseStatus: input.licenseStatus,
    }
  }
  if (input.taxStatus === 'RED') conditions.push('TAX_UNPAID')
  if (input.taxStatus === 'GREEN') conditions.push('TAX_PAID')
  if (input.taxStatus === 'GRAY') conditions.push('TAX_UNKNOWN')
  if (input.licenseStatus === 'expired') conditions.push('LICENSE_EXPIRED')

  if (conditions.includes('TAX_UNPAID')) {
    return { displayStatus: 'UNPAID', color: 'red', conditions, taxStatus: input.taxStatus, licenseStatus: input.licenseStatus }
  }
  if (conditions.includes('LICENSE_EXPIRED')) {
    return { displayStatus: 'EXPIRED', color: 'yellow', conditions, taxStatus: input.taxStatus, licenseStatus: input.licenseStatus }
  }
  if (conditions.includes('TAX_PAID')) {
    return { displayStatus: 'PAID', color: 'green', conditions, taxStatus: input.taxStatus, licenseStatus: input.licenseStatus }
  }
  return { displayStatus: 'UNKNOWN', color: 'gray', conditions, taxStatus: input.taxStatus ?? 'GRAY', licenseStatus: input.licenseStatus }
}

const SIM_PLATES = [
  { plate: 'MOG-1024', tax: 'GREEN' as const, license: 'valid' as const },
  { plate: 'MOG-2045', tax: 'RED' as const, license: 'valid' as const },
  { plate: 'MOG-3108', tax: 'GREEN' as const, license: 'expired' as const },
  { plate: 'MOG-4512', tax: 'RED' as const, license: 'expired' as const },
  { plate: 'MOG-5620', tax: 'GREEN' as const, license: 'valid' as const },
  { plate: 'MOG-6731', tax: 'GRAY' as const, license: 'valid' as const },
  { plate: 'MOG-7842', tax: 'GREEN' as const, license: 'valid' as const },
  { plate: 'MOG-8953', tax: 'RED' as const, license: 'valid' as const },
  { plate: 'MOG-9064', tax: 'GREEN' as const, license: 'expired' as const },
  { plate: 'MOG-1175', tax: 'GREEN' as const, license: 'valid' as const },
  { plate: 'MOG-2286', tax: 'RED' as const, license: 'valid' as const },
  { plate: 'MOG-3397', tax: 'GREEN' as const, license: 'valid' as const },
  { plate: 'MOG-4408', tax: 'GRAY' as const, license: 'unknown' as const },
  { plate: 'MOG-5519', tax: 'GREEN' as const, license: 'valid' as const },
  { plate: 'MOG-6621', tax: 'RED' as const, license: 'valid' as const },
]

export async function registerCarla(app: FastifyInstance) {
  // In-memory latest frame + metrics for dashboard (bridge posts JPEG base64).
  const runtime: {
    cameras: Map<string, Record<string, unknown>>
    latestFrame: Map<string, { mime: string; base64: string; at: string }>
    metrics: Record<string, unknown>
  } = {
    cameras: new Map(),
    latestFrame: new Map(),
    metrics: {},
  }

  app.post('/carla/sim/seed', async (req, reply) => {
    const allowed = assertCvToken(String(req.headers['x-cv-token'] || ''))
    if (!allowed) {
      await requirePermission('demo:run')(req, reply)
      if (reply.sent || !req.authUser) return
    }
    const ownerId = randomUUID()
    await app.db.collection('vehicleOwners').updateOne(
      { _id: ownerId },
      {
        $setOnInsert: {
          _id: ownerId,
          name: 'CARLA Simulation Owner (NOT REAL)',
          phone: null,
          district: 'Banadir',
          source: 'simulated',
          simulationEnvironment: 'carla',
          createdAt: new Date().toISOString(),
        },
      },
      { upsert: true },
    )

    const cameraId = 'cam-cctv-01'
    await app.db.collection('cameras').updateOne(
      { _id: cameraId },
      {
        $set: {
          _id: cameraId,
          name: 'CARLA Town10HD CCTV-01',
          code: 'CARLA-CCTV-01',
          district: 'Banadir',
          feedType: 'simulated',
          connectionStatus: 'online',
          liveFeedStatus: 'available',
          source: 'simulated',
          simulationEnvironment: 'carla',
          location: { type: 'Point', coordinates: [45.3182, 2.0469] },
          updatedAt: new Date().toISOString(),
        },
        $setOnInsert: { createdAt: new Date().toISOString() },
      },
      { upsert: true },
    )

    const created: string[] = []
    for (const row of SIM_PLATES) {
      const normalized = normalizePlate(row.plate)
      const existing = await app.db.collection('vehicles').findOne({ 'plate.normalized': normalized })
      const vehicleId = existing?._id ?? randomUUID()
      await app.db.collection('vehicles').updateOne(
        { 'plate.normalized': normalized },
        {
          $set: {
            plate: { raw: row.plate, normalized },
            category: 'car',
            color: 'sim-white',
            district: 'Banadir',
            ownerId,
            status: 'active',
            recordStatus: 'active',
            source: 'simulated',
            simulationEnvironment: 'carla',
            updatedAt: new Date().toISOString(),
          },
          $setOnInsert: {
            _id: vehicleId,
            createdAt: new Date().toISOString(),
            registrationHistory: [],
          },
        },
        { upsert: true },
      )
      const vehicle = await app.db.collection('vehicles').findOne({ 'plate.normalized': normalized })
      if (!vehicle) continue

      // Clear prior sim tax rows for this vehicle then seed intended status
      await app.db.collection('taxAssessments').deleteMany({ vehicleId: vehicle._id, simulationEnvironment: 'carla' })
      await app.db.collection('taxPayments').deleteMany({ vehicleId: vehicle._id, simulationEnvironment: 'carla' })
      await app.db.collection('vehicleLicenses').deleteMany({ vehicleId: vehicle._id, simulationEnvironment: 'carla' })

      if (row.tax !== 'GRAY') {
        const assessmentId = randomUUID()
        const amount = 100
        await app.db.collection('taxAssessments').insertOne({
          _id: assessmentId,
          vehicleId: vehicle._id,
          amount,
          dueAt: new Date(Date.now() + 30 * 86400000).toISOString(),
          period: '2026-Q1-SIM',
          source: 'simulated',
          simulationEnvironment: 'carla',
        })
        if (row.tax === 'GREEN') {
          await app.db.collection('taxPayments').insertOne({
            _id: randomUUID(),
            vehicleId: vehicle._id,
            assessmentId,
            amount,
            method: 'sim',
            reference: `SIM-${normalized}`,
            verified: true,
            paidAt: new Date().toISOString(),
            source: 'simulated',
            simulationEnvironment: 'carla',
          })
        }
      }

      const expiresAt =
        row.license === 'expired'
          ? new Date(Date.now() - 40 * 86400000).toISOString()
          : row.license === 'valid'
            ? new Date(Date.now() + 365 * 86400000).toISOString()
            : null
      if (expiresAt) {
        await app.db.collection('vehicleLicenses').insertOne({
          _id: randomUUID(),
          vehicleId: vehicle._id,
          licenseNumber: `SIM-LIC-${normalized}`,
          issuedAt: new Date(Date.now() - 200 * 86400000).toISOString(),
          expiresAt,
          status: row.license === 'expired' ? 'valid' : 'valid',
          source: 'simulated',
          simulationEnvironment: 'carla',
        })
      }
      created.push(row.plate)
    }

    await app.db.collection('vehicles').createIndex({ source: 1, simulationEnvironment: 1 }).catch(() => undefined)
    await app.db.collection('vehicles').createIndex({ simulationEnvironment: 1, 'plate.normalized': 1 }).catch(() => undefined)

    return {
      ok: true,
      source: 'simulated',
      simulationEnvironment: 'carla',
      cameraId,
      plates: created,
      note: 'Simulation-only records. Not government registrations.',
    }
  })

  app.get('/carla/cameras', { preHandler: requirePermission('camera:view') }, async () => {
    const dbCams = await app.db
      .collection('cameras')
      .find({ $or: [{ simulationEnvironment: 'carla' }, { code: /^CARLA/i }, { _id: 'cam-cctv-01' }] })
      .toArray()
    const live = [...runtime.cameras.values()]
    return { cameras: dbCams, live, source: 'simulated' }
  })

  app.get('/carla/cameras/:cameraId/status', { preHandler: requirePermission('camera:view') }, async (req) => {
    const { cameraId } = req.params as { cameraId: string }
    const cam = await app.db.collection('cameras').findOne({ _id: cameraId })
    const live = runtime.cameras.get(cameraId) || null
    return { camera: cam, live, metrics: runtime.metrics }
  })

  app.get('/carla/cameras/:cameraId/frame', { preHandler: requirePermission('camera:view') }, async (req, reply) => {
    const { cameraId } = req.params as { cameraId: string }
    const frame = runtime.latestFrame.get(cameraId)
    if (!frame) throw new HttpError(404, 'No frame yet', 'NOT_FOUND')
    const buf = Buffer.from(frame.base64, 'base64')
    return reply.type(frame.mime).header('x-frame-at', frame.at).send(buf)
  })

  app.get('/carla/detections', { preHandler: requirePermission('detection:read') }, async (req) => {
    const q = req.query as { limit?: string }
    const limit = Math.min(100, Number(q.limit || 40))
    const rows = await app.db
      .collection('cameraDetections')
      .find({ source: 'simulated', cameraId: { $in: ['cam-cctv-01'] } })
      .sort({ timestamp: -1 })
      .limit(limit)
      .toArray()
    return { detections: rows, source: 'simulated' }
  })

  app.get('/carla/anpr/events', { preHandler: requirePermission('detection:read') }, async (req) => {
    const q = req.query as { limit?: string }
    const limit = Math.min(100, Number(q.limit || 40))
    const rows = await app.db
      .collection('carlaAnprEvents')
      .find({})
      .sort({ timestamp: -1 })
      .limit(limit)
      .toArray()
    return { events: rows, source: 'simulated' }
  })

  app.get('/carla/vehicles/:plate', { preHandler: requirePermission('vehicle:read') }, async (req) => {
    const plate = normalizePlate(String((req.params as { plate: string }).plate || ''))
    const vehicle = await app.db.collection('vehicles').findOne({ 'plate.normalized': plate })
    if (!vehicle) throw new HttpError(404, 'Vehicle not found', 'NOT_FOUND')
    const tax = await rollupTax(app.db, vehicle._id)
    const license = await currentLicense(app.db, vehicle._id)
    const showOwner = hasPermission(req.authUser!.role, 'owner:read')
    let owner = null
    if (showOwner && vehicle.ownerId) {
      owner = await app.db.collection('vehicleOwners').findOne({ _id: vehicle.ownerId })
    }
    const display = displayStatus({
      taxStatus: tax.taxStatus,
      licenseStatus: license.licenseStatus,
      registry: 'matched',
    })
    return {
      vehicle: {
        id: vehicle._id,
        plate: vehicle.plate,
        category: vehicle.category,
        color: vehicle.color,
        district: vehicle.district,
        status: vehicle.status,
        source: vehicle.source,
        simulationEnvironment: vehicle.simulationEnvironment ?? null,
      },
      taxStatus: tax.taxStatus,
      licenseStatus: license.licenseStatus,
      display,
      owner: showOwner ? owner : undefined,
    }
  })

  app.get('/carla/vehicles/:plate/tax-status', { preHandler: requirePermission('tax:read') }, async (req) => {
    const plate = normalizePlate(String((req.params as { plate: string }).plate || ''))
    const vehicle = await app.db.collection('vehicles').findOne({ 'plate.normalized': plate })
    if (!vehicle) {
      return {
        plate,
        registry: 'missing',
        taxStatus: 'GRAY',
        licenseStatus: 'unknown',
        display: displayStatus({ taxStatus: null, licenseStatus: 'unknown', registry: 'missing' }),
      }
    }
    const tax = await rollupTax(app.db, vehicle._id)
    const license = await currentLicense(app.db, vehicle._id)
    return {
      plate,
      registry: 'matched',
      taxStatus: tax.taxStatus,
      licenseStatus: license.licenseStatus,
      display: displayStatus({
        taxStatus: tax.taxStatus,
        licenseStatus: license.licenseStatus,
        registry: 'matched',
      }),
      source: vehicle.source,
      simulationEnvironment: vehicle.simulationEnvironment ?? null,
    }
  })

  app.get('/carla/traffic/analytics', { preHandler: requirePermission('traffic:read') }, async () => {
    const since = new Date(Date.now() - 3600_000).toISOString()
    const events = await app.db.collection('carlaAnprEvents').find({ timestamp: { $gte: since } }).toArray()
    const byClass: Record<string, number> = {}
    const byTax: Record<string, number> = {}
    for (const e of events) {
      const vc = String(e.vehicleClass || 'unknown')
      byClass[vc] = (byClass[vc] || 0) + 1
      const display =
        (e.display && typeof e.display === 'object' ? e.display.displayStatus : null) ||
        e.displayStatus ||
        e.taxStatus ||
        'UNKNOWN'
      const ts = String(display)
      byTax[ts] = (byTax[ts] || 0) + 1
    }
    return {
      windowHours: 1,
      eventCount: events.length,
      byClass,
      byTax,
      metrics: runtime.metrics,
      source: 'simulated',
    }
  })

  const eventSchema = z.object({
    cameraId: z.string().default('cam-cctv-01'),
    timestamp: z.string().optional(),
    recognizedPlate: z.string(),
    ocrConfidence: z.number().min(0).max(1),
    ocrStatus: z.enum(['OK', 'LOW_CONFIDENCE', 'UNREADABLE', 'NO_PLATE']).default('OK'),
    vehicleTrackingId: z.string().optional(),
    vehicleClass: z.string().default('car'),
    detectionConfidence: z.number().min(0).max(1).default(0.5),
    plateCropBase64: z.string().optional(),
    frameBase64: z.string().optional(),
    frameMime: z.string().default('image/jpeg'),
    latenciesMs: z.record(z.number()).optional(),
    source: sourceSchema.default('simulated'),
    ingestToDetections: z.boolean().default(true),
  })

  app.post('/carla/anpr/events', async (req, reply) => {
    const allowed = assertCvToken(String(req.headers['x-cv-token'] || ''))
    if (!allowed) {
      await requirePermission('demo:run')(req, reply)
      if (reply.sent || !req.authUser) return
    }
    const actor = req.authUser
      ? { id: req.authUser.id, role: req.authUser.role }
      : { id: 'cv-bridge', role: 'cv' }
    const body = eventSchema.parse(req.body)
    if (body.source !== 'simulated') {
      throw new HttpError(400, 'CARLA bridge must use source=simulated', 'INVALID_SOURCE')
    }

    const normalized = normalizePlate(body.recognizedPlate)
    const low = body.ocrStatus !== 'OK' || body.ocrConfidence < Number(process.env.OCR_CONFIDENCE_THRESHOLD || 0.75)
    let vehicle = null as Record<string, any> | null
    let taxStatus: string | null = null
    let licenseStatus: string | null = null
    let registry: string = low ? 'unmatched' : 'missing'

    if (!low && normalized.length >= 4) {
      vehicle = await app.db.collection('vehicles').findOne({ 'plate.normalized': normalized })
      if (vehicle) {
        registry = 'matched'
        taxStatus = (await rollupTax(app.db, vehicle._id)).taxStatus
        licenseStatus = (await currentLicense(app.db, vehicle._id)).licenseStatus
      }
    }

    const display = displayStatus({
      ocrStatus: body.ocrStatus,
      taxStatus,
      licenseStatus,
      registry,
    })

    const eventId = randomUUID()
    const timestamp = body.timestamp ?? new Date().toISOString()
    const event = {
      _id: eventId,
      eventId,
      cameraId: body.cameraId,
      timestamp,
      recognizedPlate: body.recognizedPlate,
      plateNormalized: normalized,
      ocrConfidence: body.ocrConfidence,
      ocrStatus: body.ocrStatus,
      vehicleTrackingId: body.vehicleTrackingId ?? null,
      vehicleClass: body.vehicleClass,
      detectionConfidence: body.detectionConfidence,
      registryMatch: registry === 'matched',
      registry,
      vehicleId: vehicle?._id ?? null,
      vehicle: vehicle
        ? {
            plate: vehicle.plate,
            category: vehicle.category,
            color: vehicle.color,
            status: vehicle.status,
            source: vehicle.source,
            simulationEnvironment: vehicle.simulationEnvironment ?? 'carla',
          }
        : null,
      taxStatus,
      licenseStatus,
      display,
      latenciesMs: body.latenciesMs ?? null,
      hasPlateCrop: Boolean(body.plateCropBase64),
      hasFrame: Boolean(body.frameBase64),
      source: 'simulated',
      simulationEnvironment: 'carla',
      establishesViolation: false,
    }

    await app.db.collection('carlaAnprEvents').insertOne(event)

    if (body.frameBase64) {
      runtime.latestFrame.set(body.cameraId, {
        mime: body.frameMime,
        base64: body.frameBase64,
        at: timestamp,
      })
      runtime.cameras.set(body.cameraId, {
        cameraId: body.cameraId,
        connectionStatus: 'online',
        lastEventAt: timestamp,
        source: 'simulated',
      })
    }
    if (body.latenciesMs) runtime.metrics = { ...runtime.metrics, ...body.latenciesMs, updatedAt: timestamp }

    let detection = null
    if (body.ingestToDetections && body.ocrStatus === 'OK' && !low) {
      try {
        detection = await ingestDetection(
          app,
          {
            cameraId: body.cameraId,
            plateRaw: body.recognizedPlate,
            vehicleClass: body.vehicleClass,
            detectionConfidence: body.detectionConfidence,
            ocrConfidence: body.ocrConfidence,
            source: 'simulated',
            trackId: body.vehicleTrackingId,
            timestamp,
          },
          actor,
        )
      } catch (err) {
        app.log.warn({ err }, 'carla ingestDetection skipped')
      }
    }

    await app.bus.publish('carla-anpr', event)
    await app.bus.publish('detections', event)

    return { ok: true, event, detectionId: detection?._id ?? null }
  })

  app.post('/carla/cameras/:cameraId/heartbeat', async (req, reply) => {
    const allowed = assertCvToken(String(req.headers['x-cv-token'] || ''))
    if (!allowed) {
      await requirePermission('camera:manage')(req, reply)
      if (reply.sent || !req.authUser) return
    }
    const { cameraId } = req.params as { cameraId: string }
    const body = z
      .object({
        fps: z.number().optional(),
        gpuMemMb: z.number().optional(),
        connected: z.boolean().default(true),
        metrics: z.record(z.any()).optional(),
        frameBase64: z.string().optional(),
        frameMime: z.string().default('image/jpeg'),
      })
      .parse(req.body || {})
    const at = new Date().toISOString()
    runtime.cameras.set(cameraId, {
      cameraId,
      connectionStatus: body.connected ? 'online' : 'offline',
      fps: body.fps,
      gpuMemMb: body.gpuMemMb,
      lastHeartbeatAt: at,
      source: 'simulated',
      ...(body.metrics || {}),
    })
    if (body.metrics) runtime.metrics = { ...runtime.metrics, ...body.metrics, updatedAt: at }
    if (body.frameBase64) {
      runtime.latestFrame.set(cameraId, { mime: body.frameMime, base64: body.frameBase64, at })
    }
    await app.db.collection('cameras').updateOne(
      { _id: cameraId },
      {
        $set: {
          connectionStatus: body.connected ? 'online' : 'offline',
          liveFeedStatus: body.connected ? 'available' : 'outage',
          lastSuccessfulConnection: at,
        },
      },
    )
    return { ok: true, at }
  })

  app.post('/carla/registry/lookup', { preHandler: requirePermission('vehicle:read') }, async (req) => {
    const body = z.object({ plates: z.array(z.string()).max(32) }).parse(req.body)
    const map = await presentVehiclesLive(app.db, body.plates, req.authUser!)
    const out: Record<string, unknown> = {}
    for (const [k, v] of map) out[k] = v
    return { vehicles: out, source: 'mixed' }
  })
}
