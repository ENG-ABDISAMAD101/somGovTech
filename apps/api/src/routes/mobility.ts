import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { assignmentRoleError, findCameraConflicts, userCanUseCheckpointCamera, type CheckpointAssignment } from '../checkpoint-assignments'
import {
  DISTRICTS,
  NOT_A_VIOLATION,
  adaptLegacyTrafficJson,
  mergeTimelines,
  normalizeStandardEvents,
  type TrafficEventFile,
  cameraSchema,
  checkpointSchema,
  detectionIngestSchema,
  hasPermission,
  incidentSchema,
  reviewSchema,
  routeSchema,
  sessionSchema,
} from '@somgov/shared'
import { audit } from '../audit'
import { presentVehiclesLive } from '../domain'
import { assertScope, requirePermission, requireUser } from '../guard'
import { HttpError, parse, pub, repoRoot } from '../http'
import { findRoute, forecastSegment, ingestDetection } from '../mobility'
import { taxAlertOnCooldown } from '../ultramsg'

const MOGADISHU_BBOX = { west: 45.22, south: 1.96, east: 45.4, north: 2.12 }

const CAMERA_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

/**
 * Event files for one camera. A standard file in data/traffic-events wins; otherwise the
 * legacy per-frame file in apps/web/public/cctv is read and adapted. Source files are not modified.
 */
async function loadTrafficEventFiles(cameraId: string): Promise<TrafficEventFile[]> {
  if (!CAMERA_ID_RE.test(cameraId)) throw new HttpError(400, 'Invalid camera id', 'VALIDATION')
  const standard = path.join(repoRoot(), 'data', 'traffic-events', `${cameraId}.json`)
  const legacy = path.join(repoRoot(), 'apps', 'web', 'public', 'cctv', `${cameraId}.json`)
  const standardRaw = await readFile(standard, 'utf8').catch(() => null)
  const raw = standardRaw ?? (await readFile(legacy, 'utf8').catch(() => null))
  if (raw === null) return []
  try {
    // Strip a UTF-8 byte-order mark: files saved on Windows often start with one.
    const json = JSON.parse(raw.replace(/^\uFEFF/, '')) as unknown
    return [standardRaw !== null ? normalizeStandardEvents(json) : adaptLegacyTrafficJson(json, `${cameraId}-legacy`)]
  } catch (error) {
    throw new HttpError(500, `Traffic event file is invalid: ${(error as Error).message}`, 'INVALID_EVENTS')
  }
}

function normalizePlace(value: string) {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function matchDistrict(...candidates: Array<string | null | undefined>) {
  const aliases: Record<string, (typeof DISTRICTS)[number]> = {
    hawlwadaag: 'Howlwadaag',
    howlwadaag: 'Howlwadaag',
    'hawl wadaag': 'Howlwadaag',
    xawlwadaag: 'Howlwadaag',
    tarabuunka: 'Hodan',
    'barxadii tarabuunka': 'Hodan',
  }

  for (const raw of candidates) {
    if (!raw) continue
    const n = normalizePlace(raw)
    const compact = n.replace(/\s+/g, '')
    if (aliases[n]) return aliases[n]
    if (aliases[compact]) return aliases[compact]
    for (const [alias, district] of Object.entries(aliases)) {
      if (n.includes(alias) || compact.includes(alias.replace(/\s+/g, ''))) return district
    }
    const exact = DISTRICTS.find((d) => normalizePlace(d) === n || normalizePlace(d).replace(/\s+/g, '') === compact)
    if (exact) return exact
    const soft = DISTRICTS.find((d) => {
      const dn = normalizePlace(d)
      return n.includes(dn) || dn.includes(n) || compact.includes(dn.replace(/\s+/g, ''))
    })
    if (soft) return soft
  }
  return 'Hodan'
}

type NominatimHit = {
  place_id: number
  display_name: string
  lat: string
  lon: string
  name?: string
  address?: Record<string, string>
}

async function geocodeMogadishu(query: string) {
  const url = new URL('https://nominatim.openstreetmap.org/search')
  url.searchParams.set('q', `${query}, Mogadishu, Somalia`)
  url.searchParams.set('format', 'jsonv2')
  url.searchParams.set('addressdetails', '1')
  url.searchParams.set('limit', '8')
  url.searchParams.set('countrycodes', 'so')
  url.searchParams.set('viewbox', `${MOGADISHU_BBOX.west},${MOGADISHU_BBOX.north},${MOGADISHU_BBOX.east},${MOGADISHU_BBOX.south}`)
  url.searchParams.set('bounded', '0')

  const res = await fetch(url.toString(), {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'SOMGOV/1.0 (mogadishu-ops-geocode)',
    },
  })
  if (!res.ok) return []

  const hits = (await res.json()) as NominatimHit[]
  const places = []
  const seen = new Set<string>()

  for (const hit of hits) {
    const lng = Number(hit.lon)
    const lat = Number(hit.lat)
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
    if (
      lng < MOGADISHU_BBOX.west ||
      lng > MOGADISHU_BBOX.east ||
      lat < MOGADISHU_BBOX.south ||
      lat > MOGADISHU_BBOX.north
    ) {
      continue
    }

    const a = hit.address ?? {}
    const label =
      hit.name ||
      a.amenity ||
      a.road ||
      a.neighbourhood ||
      a.suburb ||
      a.locality ||
      a.quarter ||
      hit.display_name.split(',')[0]?.trim() ||
      'Location'
    const district = matchDistrict(
      a.city_district,
      a.district,
      a.suburb,
      a.neighbourhood,
      a.locality,
      a.quarter,
      hit.display_name,
      label,
    )
    const key = `${normalizePlace(label)}|${lng.toFixed(4)}|${lat.toFixed(4)}`
    if (seen.has(key)) continue
    seen.add(key)

    places.push({
      id: `osm-${hit.place_id}`,
      label,
      address: hit.display_name,
      district,
      coordinates: [lng, lat] as [number, number],
    })
  }

  return places
}

export async function registerMobility(app: FastifyInstance) {
  app.get('/geo/search', { preHandler: requireUser() }, async (req) => {
    const role = req.authUser!.role
    const allowed =
      hasPermission(role, 'user:manage') || hasPermission(role, 'camera:manage')
    if (!allowed) throw new HttpError(403, 'You do not have access to this.', 'FORBIDDEN')
    const q = String((req.query as { q?: string }).q ?? '').trim()
    if (q.length < 2) return { places: [] }
    const places = await geocodeMogadishu(q)
    return { places }
  })

  app.get('/cameras', { preHandler: requirePermission('camera:view') }, async (req) => {
    const filter: Record<string, unknown> = {}
    if (req.authUser!.role === 'TRAFFIC_USER' && req.authUser!.districts.length) filter.district = { $in: req.authUser!.districts }
    if (req.authUser!.role === 'CHECKPOINT_USER') filter.checkpointId = { $in: req.authUser!.checkpointIds }
    const cameras = await app.db.collection('cameras').find(filter).toArray()
    return { cameras: cameras.map((camera) => pub(camera)) }
  })

  app.post('/cameras', { preHandler: requirePermission('camera:manage') }, async (req) => {
    const body = parse(cameraSchema, req.body)
    const id = randomUUID()
    const camera = {
      _id: id,
      ...body,
      code: (body.code?.trim() || `CAM-${id.slice(0, 8)}`).toUpperCase(),
      connectionStatus: 'offline',
      liveFeedStatus: 'unknown',
      lastSuccessfulConnection: null,
      createdAt: new Date().toISOString(),
    }
    await app.db.collection('cameras').insertOne(camera)
    await audit(req, { action: 'camera:create', resource: 'camera', resourceId: id })
    return pub(camera)
  })

  app.patch('/cameras/:id', { preHandler: requirePermission('camera:manage') }, async (req) => {
    const id = (req.params as { id: string }).id
    const raw = (req.body ?? {}) as Record<string, unknown>
    const body = parse(cameraSchema.partial(), req.body)
    const $set: Record<string, unknown> = { ...body }
    if (typeof raw.disabled === 'boolean') $set.disabled = raw.disabled
    if (
      raw.connectionStatus === 'online' ||
      raw.connectionStatus === 'offline' ||
      raw.connectionStatus === 'degraded'
    ) {
      $set.connectionStatus = raw.connectionStatus
    }
    await app.db.collection('cameras').updateOne({ _id: id }, { $set })
    await audit(req, { action: 'camera:update', resource: 'camera', resourceId: id, after: $set })
    return pub(await app.db.collection('cameras').findOne({ _id: id }))
  })

  const checkpointPatchSchema = z.object({
    name: z.string().trim().min(2).max(80).optional(),
    cameraIds: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
    allowCameraSharing: z.boolean().optional(),
  })
  const checkpointUsersSchema = z.object({ userIds: z.array(z.string().min(1).max(64)).max(200) })

  async function loadCheckpointAssignments(): Promise<CheckpointAssignment[]> {
    const rows = await app.db
      .collection('checkpoints')
      .find({}, { projection: { cameraIds: 1, allowCameraSharing: 1 } })
      .toArray()
    return rows.map((row) => ({
      id: String(row._id),
      cameraIds: (row.cameraIds ?? []) as string[],
      allowCameraSharing: Boolean(row.allowCameraSharing),
    }))
  }

  // Admin: change checkpoint name, camera assignment and explicit camera sharing.
  app.patch('/checkpoints/:id', { preHandler: requirePermission('user:manage') }, async (req) => {
    const id = (req.params as { id: string }).id
    const body = parse(checkpointPatchSchema, req.body)
    const current = await app.db.collection('checkpoints').findOne({ _id: id })
    if (!current) throw new HttpError(404, 'Checkpoint not found', 'NOT_FOUND')
    const cameraIds = body.cameraIds ?? ((current.cameraIds ?? []) as string[])
    const allowCameraSharing = body.allowCameraSharing ?? Boolean(current.allowCameraSharing)
    if (body.cameraIds) {
      const found = await app.db
        .collection('cameras')
        .find({ _id: { $in: cameraIds } }, { projection: { _id: 1 } })
        .toArray()
      const known = new Set(found.map((row) => String(row._id)))
      const missing = cameraIds.filter((cameraId) => !known.has(cameraId))
      if (missing.length) throw new HttpError(400, `Unknown camera: ${missing.join(', ')}`, 'VALIDATION')
    }
    const conflicts = findCameraConflicts(await loadCheckpointAssignments(), { id, cameraIds, allowCameraSharing })
    if (conflicts.length) {
      throw new HttpError(
        409,
        `Camera already assigned: ${conflicts.map((c) => `${c.cameraId} is on ${c.checkpointId} (${c.reason})`).join('; ')}`,
        'CONFLICT',
      )
    }
    const update = {
      ...(body.name ? { name: body.name } : {}),
      cameraIds,
      allowCameraSharing,
      updatedAt: new Date().toISOString(),
    }
    await app.db.collection('checkpoints').updateOne({ _id: id }, { $set: update })
    await audit(req, { action: 'checkpoint:update', resource: 'checkpoint', resourceId: id, after: update })
    return pub(await app.db.collection('checkpoints').findOne({ _id: id }))
  })

  // Admin: set which checkpoint users are assigned to this checkpoint (others are removed).
  app.patch('/checkpoints/:id/users', { preHandler: requirePermission('user:manage') }, async (req) => {
    const id = (req.params as { id: string }).id
    const body = parse(checkpointUsersSchema, req.body)
    const checkpoint = await app.db.collection('checkpoints').findOne({ _id: id })
    if (!checkpoint) throw new HttpError(404, 'Checkpoint not found', 'NOT_FOUND')
    const wanted = [...new Set(body.userIds)]
    const users = await app.db
      .collection('users')
      .find({ _id: { $in: wanted } }, { projection: { role: 1 } })
      .toArray()
    if (users.length !== wanted.length) throw new HttpError(400, 'One or more users do not exist', 'VALIDATION')
    for (const user of users) {
      const error = assignmentRoleError(String(user.role), [id])
      if (error) throw new HttpError(400, `${String(user._id)}: ${error}`, 'VALIDATION')
    }
    await app.db.collection('users').updateMany({ _id: { $in: wanted } }, { $addToSet: { checkpointIds: id } })
    await app.db.collection('users').updateMany({ checkpointIds: id, _id: { $nin: wanted } }, { $pull: { checkpointIds: id } })
    await audit(req, { action: 'checkpoint:users', resource: 'checkpoint', resourceId: id, after: { userIds: wanted } })
    return { id, userIds: wanted }
  })

  // Traffic events for one camera. Checkpoint users only for cameras on their own checkpoints.
  app.get('/cameras/:id/traffic-events', { preHandler: requirePermission('camera:view') }, async (req) => {
    const cameraId = (req.params as { id: string }).id
    const all = await loadCheckpointAssignments()
    if (!userCanUseCheckpointCamera(req.authUser!, cameraId, all)) {
      throw new HttpError(403, 'Outside your assigned area.', 'FORBIDDEN')
    }
    const files = await loadTrafficEventFiles(cameraId)
    return {
      cameraId,
      sources: files.map((file) => ({ sceneId: file.sceneId, events: file.events.length })),
      events: mergeTimelines(files),
    }
  })

  app.get('/checkpoints', { preHandler: requirePermission('checkpoint:read') }, async (req) => {
    const filter: Record<string, unknown> = {}
    if (req.authUser!.role === 'CHECKPOINT_USER') filter._id = { $in: req.authUser!.checkpointIds }
    const rows = await app.db.collection('checkpoints').find(filter).toArray()
    return { checkpoints: rows.map((row) => pub(row)) }
  })

  app.post('/checkpoints', { preHandler: requirePermission('user:manage') }, async (req) => {
    const body = parse(checkpointSchema, req.body)
    const id = randomUUID()
    await app.db.collection('checkpoints').insertOne({
      _id: id,
      ...body,
      createdAt: new Date().toISOString(),
      source: 'live',
    })
    await audit(req, { action: 'checkpoint:create', resource: 'checkpoint', resourceId: id, after: body })
    return { id, ...pub({ _id: id, ...body }) }
  })

  /** Every registry vehicle whose tax is due. Registry records, not camera sightings. */
  app.get('/checkpoints/:id/tax-due', { preHandler: requirePermission('checkpoint:operate') }, async (req) => {
    const id = (req.params as { id: string }).id
    assertScope(req.authUser!, { checkpointId: id })
    // Only vehicles with an assessment can be due, so start from the assessments
    const vehicleIds = await app.db.collection('taxAssessments').distinct('vehicleId')
    const vehicles = await app.db
      .collection('vehicles')
      .find({ _id: { $in: vehicleIds as any[] } })
      .limit(500)
      .toArray()
    const registry = await presentVehiclesLive(
      app.db,
      vehicles.map((vehicle) => String(vehicle.plate?.normalized || vehicle.plate?.raw || '')),
      req.authUser!,
    )
    const due = [...registry.values()]
      .filter((vehicle) => vehicle.taxStatus === 'RED')
      .map((vehicle) => ({
        id: String(vehicle.id),
        plate: (vehicle.plate as { raw?: string; normalized?: string })?.raw ?? (vehicle.plate as { normalized?: string })?.normalized ?? '',
        category: (vehicle.category as string | undefined) ?? null,
        color: (vehicle.color as string | null) ?? null,
        ownerName: (vehicle.owner as { name?: string } | undefined)?.name ?? null,
      }))
      .sort((a, b) => a.plate.localeCompare(b.plate))
    return { vehicles: due }
  })

  app.get('/checkpoints/:id/workspace', { preHandler: requirePermission('checkpoint:operate') }, async (req) => {
    const id = (req.params as { id: string }).id
    assertScope(req.authUser!, { checkpointId: id })
    const checkpoint = await app.db.collection('checkpoints').findOne({ _id: id })
    if (!checkpoint) throw new HttpError(404, 'Checkpoint not found', 'NOT_FOUND')
    const cameras = await app.db.collection('cameras').find({ _id: { $in: checkpoint.cameraIds ?? [] } }).toArray()
    const detections = await app.db
      .collection('cameraDetections')
      .find({ checkpointId: id })
      .sort({ timestamp: -1 })
      .limit(20)
      .toArray()
    const taxDue = await app.db
      .collection('notifications')
      .find({
        kind: 'tax_due',
        $or: [{ checkpointId: id }, { checkpointId: null }, { checkpointId: { $exists: false } }],
      })
      .sort({ at: -1 })
      .limit(30)
      .toArray()
    const alerts = [
      ...taxDue.map((row) => ({
        ...pub(row),
        kind: 'tax_due',
        plate: row.plate || null,
        color: row.color ?? null,
        category: row.category ?? null,
        ownerName: row.ownerName ?? null,
        cameraId: row.cameraId ?? null,
        taxStatus: 'RED',
        severity: row.severity || 'high',
        establishesViolation: false,
        notice: NOT_A_VIOLATION,
      })),
      ...detections.map((alert) => ({
        ...pub(alert),
        kind: alert.taxStatus === 'RED' ? 'tax_due_detection' : 'detection',
        establishesViolation: false,
        notice: NOT_A_VIOLATION,
      })),
    ]
      .sort((a, b) => String(b.at || b.timestamp || '').localeCompare(String(a.at || a.timestamp || '')))
      .slice(0, 40)
    return {
      checkpoint: pub(checkpoint),
      cameras: cameras.map((camera) => pub(camera)),
      alerts,
      taxDueCount: taxDue.filter((row) => !row.read).length,
    }
  })

  app.get('/detections', { preHandler: requirePermission('detection:read') }, async (req) => {
    const query = req.query as { plate?: string; cameraId?: string }
    const filter: Record<string, unknown> = {}
    if (query.plate) filter['plate.normalized'] = query.plate.toUpperCase().replace(/[^A-Z0-9]/g, '')
    if (query.cameraId) filter.cameraId = query.cameraId
    if (req.authUser!.role === 'CHECKPOINT_USER') filter.checkpointId = { $in: req.authUser!.checkpointIds }
    if (req.authUser!.role === 'TRAFFIC_USER' && req.authUser!.districts.length) filter.district = { $in: req.authUser!.districts }
    const rows = await app.db.collection('cameraDetections').find(filter).sort({ timestamp: -1 }).limit(100).toArray()
    return { detections: rows.map((row) => ({ ...pub(row), establishesViolation: false, notice: NOT_A_VIOLATION })) }
  })

  app.post('/detections/ingest', async (req, reply) => {
    const token = String(req.headers['x-cv-token'] ?? '').trim()
    const allowed = token && token === String(process.env.CV_INGEST_TOKEN || 'dev-cv-ingest-token').trim()
    if (!allowed) {
      await requirePermission('demo:run')(req, reply)
      if (reply.sent || !req.authUser) return
    }
    const body = parse(detectionIngestSchema, req.body)
    const detection = await ingestDetection(
      app,
      body,
      req.authUser ? { id: req.authUser.id, role: req.authUser.role } : { id: 'cv-service', role: 'cv' },
      req.ip,
    )
    return { ...pub(detection), notice: NOT_A_VIOLATION }
  })

  app.get('/review', { preHandler: requirePermission('detection:read') }, async (req) => {
    const filter: Record<string, unknown> = { reviewStatus: { $in: ['needs_review', 'flagged', 'pending'] } }
    if (req.authUser!.role === 'CHECKPOINT_USER') filter.checkpointId = { $in: req.authUser!.checkpointIds }
    const rows = await app.db.collection('cameraDetections').find(filter).sort({ timestamp: -1 }).limit(100).toArray()
    return { queue: rows.map((row) => ({ ...pub(row), establishesViolation: false, notice: NOT_A_VIOLATION })) }
  })

  app.post('/detections/:id/review', { preHandler: requirePermission('review:write') }, async (req) => {
    const id = (req.params as { id: string }).id
    const body = parse(reviewSchema, req.body)
    const current = await app.db.collection('cameraDetections').findOne({ _id: id })
    if (!current) throw new HttpError(404, 'Detection not found', 'NOT_FOUND')
    assertScope(req.authUser!, { district: current.district, checkpointId: current.checkpointId })
    const after = {
      reviewStatus: body.decision === 'flagged' ? 'flagged' : body.decision === 'cleared' ? 'cleared' : 'rejected',
      reviewNote: body.note,
      reviewedBy: req.authUser!.id,
      vehicleId: body.vehicleId ?? current.vehicleId,
      establishesViolation: false,
    }
    await app.db.collection('cameraDetections').updateOne({ _id: id }, { $set: after })
    await audit(req, { action: 'detection:review', resource: 'cameraDetection', resourceId: id, before: { reviewStatus: current.reviewStatus }, after })
    return after
  })

  app.get('/traffic/segments', { preHandler: requirePermission('traffic:read') }, async () => {
    const segments = await app.db.collection('roadSegments').find().toArray()
    const withLatest = await Promise.all(
      segments.map(async (segment) => {
        const latest = await app.db.collection('trafficObservations').find({ segmentId: segment._id }).sort({ timestamp: -1 }).limit(1).next()
        return { ...pub(segment), observation: latest ? pub(latest) : null }
      }),
    )
    return { segments: withLatest, disclaimer: 'Schematic Mogadishu network for operations.' }
  })

  app.get('/traffic/observations', { preHandler: requirePermission('traffic:read') }, async (req) => {
    const segmentId = (req.query as { segmentId?: string }).segmentId
    const rows = await app.db
      .collection('trafficObservations')
      .find(segmentId ? { segmentId } : {})
      .sort({ timestamp: -1 })
      .limit(80)
      .toArray()
    return { observations: rows.map((row) => pub(row)) }
  })

  app.get('/traffic/forecast', { preHandler: requirePermission('traffic:read') }, async (req) => {
    const segmentId = String((req.query as { segmentId?: string }).segmentId ?? '')
    if (!segmentId) throw new HttpError(400, 'segmentId is required', 'VALIDATION')
    return { segmentId, forecast: await forecastSegment(app.db, segmentId), guaranteed: false }
  })

  app.get('/traffic/stats', { preHandler: requirePermission('traffic:read') }, async (req) => {
    const filter: Record<string, unknown> = {}
    if (req.authUser!.role === 'TRAFFIC_USER' && req.authUser!.districts.length) filter.district = { $in: req.authUser!.districts }
    const latest = await app.db.collection('trafficObservations').find().sort({ timestamp: -1 }).limit(10).toArray()
    const cameras = await app.db.collection('cameras').find(filter).toArray()
    const incidents = await app.db.collection('trafficEvents').countDocuments({ status: 'open' })
    const counts = latest.reduce(
      (sum, row) => {
        for (const [key, value] of Object.entries(row.counts ?? {})) sum[key] = (sum[key] ?? 0) + Number(value)
        return sum
      },
      {} as Record<string, number>,
    )
    return {
      counts,
      activeCameras: cameras.filter((camera) => camera.connectionStatus === 'online').length,
      offlineCameras: cameras.filter((camera) => camera.connectionStatus === 'offline').length,
      incidents,
      source: latest[0]?.source ?? 'simulated',
    }
  })

  app.post('/traffic/incidents', { preHandler: requirePermission('traffic:operate') }, async (req) => {
    const body = parse(incidentSchema, req.body)
    const segment = await app.db.collection('roadSegments').findOne({ _id: body.segmentId })
    if (!segment) throw new HttpError(404, 'Road not found', 'NOT_FOUND')
    assertScope(req.authUser!, { district: segment.district })
    const id = randomUUID()
    const event = {
      _id: id,
      ...body,
      district: segment.district,
      location: { type: 'Point', coordinates: segment.geometry.coordinates[0] },
      validation: 'subject to validation',
      status: 'open',
      source: 'live',
      by: req.authUser!.id,
      at: new Date().toISOString(),
    }
    await app.db.collection('trafficEvents').insertOne(event)
    await app.bus.publish('traffic', { kind: 'incident', ...event })
    await audit(req, { action: 'traffic:incident', resource: 'trafficEvent', resourceId: id })
    return pub(event)
  })

  app.get('/traffic/incidents', { preHandler: requirePermission('traffic:read') }, async () => {
    const rows = await app.db.collection('trafficEvents').find({ status: 'open' }).toArray()
    return { incidents: rows.map((row) => pub(row)) }
  })

  app.post('/traffic/sessions', { preHandler: requirePermission('traffic:operate') }, async (req) => {
    const body = parse(sessionSchema, req.body)
    const id = randomUUID()
    const session = { _id: id, ...body, userId: req.authUser!.id, startedAt: new Date().toISOString(), endedAt: null, status: 'active' }
    await app.db.collection('monitoringSessions').insertOne(session)
    await audit(req, { action: 'traffic:monitor-start', resource: 'session', resourceId: id })
    return pub(session)
  })

  app.post('/traffic/sessions/:id/stop', { preHandler: requirePermission('traffic:operate') }, async (req) => {
    const id = (req.params as { id: string }).id
    await app.db.collection('monitoringSessions').updateOne({ _id: id, userId: req.authUser!.id }, { $set: { status: 'stopped', endedAt: new Date().toISOString() } })
    await audit(req, { action: 'traffic:monitor-stop', resource: 'session', resourceId: id })
    return { id, status: 'stopped' }
  })

  app.get('/traffic/sessions', { preHandler: requirePermission('traffic:read') }, async (req) => {
    const rows = await app.db.collection('monitoringSessions').find({ userId: req.authUser!.id }).sort({ startedAt: -1 }).limit(20).toArray()
    return { sessions: rows.map((row) => pub(row)) }
  })

  app.post('/traffic/simulator', { preHandler: requirePermission('system:manage') }, async (req) => {
    const running = Boolean((req.body as { running?: boolean }).running)
    await app.db.collection('settings').updateOne({ _id: 'system' }, { $set: { trafficSimulator: running } }, { upsert: true })
    return { running, source: 'simulated' }
  })

  app.post('/traffic/route', { preHandler: requirePermission('traffic:read') }, async (req) => {
    const body = parse(routeSchema, req.body)
    return findRoute(app.db, body.origin, body.destination)
  })

  /** Live cam guide crop → CV service (OpenCV glare/shadow/far plate OCR). Never invents plates. */
  app.post('/live/plate-ocr', { preHandler: requirePermission('camera:view', { cacheUserMs: 5_000 }) }, async (req) => {
    let frame: Buffer | null = null
    let filename = 'live-frame.jpg'
    // 'crop' = the browser already located the plate, so only the characters need reading
    let crop = false
    for await (const part of req.parts()) {
      if (part.type === 'field' && part.fieldname === 'mode') crop = part.value === 'crop'
      else if (part.type === 'file' && (part.fieldname === 'frame' || part.fieldname === 'file')) {
        frame = await part.toBuffer()
        filename = part.filename || filename
      }
    }
    if (!frame?.length) throw new HttpError(400, 'frame image required', 'VALIDATION')

    // LIVE_CV_URL lets a second plate service serve the live camera without editing .env
    const cvUrl = (process.env.LIVE_CV_URL || process.env.CV_SERVICE_URL || 'http://localhost:8000').replace(/\/$/, '')
    const token = String(process.env.CV_INGEST_TOKEN || 'dev-cv-ingest-token').trim()
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(frame)], { type: 'image/jpeg' }), filename)
    form.append('camera_id', 'live-cam')
    if (crop) form.append('mode', 'crop')

    let cv: {
      found?: boolean
      plate?: string
      ocrConfidence?: number
      source?: string
      note?: string
      debug?: Record<string, unknown>
      detections?: Array<{
        plate?: string
        ocrConfidence?: number
        bbox?: { x?: number; y?: number; w?: number; h?: number }
        note?: string
      }>
    }
    try {
      const response = await fetch(`${cvUrl}/detect/frame`, {
        method: 'POST',
        headers: { 'x-cv-token': token },
        body: form,
        // Multi-car live path — det + several ROI OCR passes
        signal: AbortSignal.timeout(8_000),
      })
      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        if (response.status === 401) {
          throw new HttpError(
            502,
            'CV auth failed — API and CV CV_INGEST_TOKEN must match (restart both after .env change)',
            'CV_AUTH',
          )
        }
        throw new HttpError(502, `CV service error ${response.status}${detail ? `: ${detail.slice(0, 160)}` : ''}`, 'CV_UPSTREAM')
      }
      cv = (await response.json()) as typeof cv
    } catch (error) {
      if (error instanceof HttpError) throw error
      const name = error instanceof Error ? error.name : ''
      const message = error instanceof Error ? error.message : String(error ?? '')
      if (name === 'TimeoutError' || /aborted|timeout/i.test(message)) {
        throw new HttpError(504, 'CV OCR timed out — hold plate in guide and retry', 'CV_TIMEOUT')
      }
      throw new HttpError(
        503,
        'CV service unreachable — start apps/cv-service (OpenCV plate OCR). Browser OCR will not invent plates.',
        'CV_DOWN',
      )
    }

    const plate = String(cv.plate || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')

    const rawDetections = (cv.detections || [])
      .map((row) => {
        const p = String(row.plate || '')
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, '')
        if (!p) return null
        const bbox = row.bbox || {}
        return {
          plate: p,
          ocrConfidence: Number(row.ocrConfidence ?? 0),
          bbox: {
            x: Math.max(0, Math.min(1, Number(bbox.x ?? 0))),
            y: Math.max(0, Math.min(1, Number(bbox.y ?? 0))),
            w: Math.max(0, Math.min(1, Number(bbox.w ?? 0))),
            h: Math.max(0, Math.min(1, Number(bbox.h ?? 0))),
          },
          note: row.note || '',
        }
      })
      .filter((row): row is NonNullable<typeof row> => Boolean(row))

    // One-shot: OCR plates + tax/registry together (never fail the OCR path on Atlas blips)
    let registry = new Map<string, Record<string, unknown>>()
    try {
      registry = await presentVehiclesLive(
        app.db,
        rawDetections.map((d) => d.plate).concat(plate ? [plate] : []),
        req.authUser!,
      )
    } catch (err) {
      req.log.warn(
        { err },
        'live plate registry enrich failed — returning OCR locks without tax',
      )
    }

    const detections = rawDetections.map((row) => {
      const key = row.plate.toUpperCase().replace(/[^A-Z0-9]/g, '')
      const vehicle = registry.get(key) ?? null
      return {
        ...row,
        found: Boolean(vehicle),
        vehicle,
        taxStatus: (vehicle?.taxStatus as 'GREEN' | 'RED' | 'GRAY' | undefined) ?? null,
      }
    })

    // Prefer a registered lock as the primary plate when available
    const primary =
      detections.find((d) => d.found) ||
      detections[0] ||
      (plate
        ? {
            plate,
            ocrConfidence: Number(cv.ocrConfidence ?? 0),
            found: registry.has(plate),
            vehicle: registry.get(plate) ?? null,
            taxStatus: (registry.get(plate)?.taxStatus as 'GREEN' | 'RED' | 'GRAY' | undefined) ?? null,
          }
        : null)

    // Live only: tax RED locks → ingest (WhatsApp owner + checkpoint alert). Cooldown avoids frame spam.
    const liveCameraId = process.env.LIVE_TAX_ALERT_CAMERA_ID || 'cam-airport'
    const redPlates = new Set<string>()
    for (const row of detections) {
      if (row.taxStatus !== 'RED' || !row.found || !row.vehicle) continue
      const key = row.plate.toUpperCase().replace(/[^A-Z0-9]/g, '')
      if (!key || redPlates.has(key) || taxAlertOnCooldown(key)) continue
      // Crop reads are quick and frequent; only a near-certain one may message an owner
      if (crop && row.ocrConfidence < 0.9) continue
      redPlates.add(key)
      const category = String((row.vehicle as { category?: string }).category || 'car')
      void ingestDetection(
        app,
        {
          cameraId: liveCameraId,
          plateRaw: row.plate,
          vehicleClass: category,
          detectionConfidence: Math.max(0.7, Number(row.ocrConfidence || 0.8)),
          ocrConfidence: Math.max(0.7, Number(row.ocrConfidence || 0.8)),
          source: 'live',
        },
        { id: req.authUser!.id, role: req.authUser!.role },
        req.ip,
      ).catch((err) => {
        req.log.warn({ err, plate: row.plate }, 'live tax-due ingest failed')
      })
    }

    // The audit insert must not add a database round trip to every live read. audit() never throws.
    if (!crop || detections.length) {
      void audit(req, {
        action: 'live:plate-ocr',
        resource: 'live',
        resourceId: null,
        meta: {
          plate: primary?.plate || plate || null,
          found: Boolean(primary?.found),
          locks: detections.length,
          matched: detections.filter((d) => d.found).length,
          taxDueQueued: [...redPlates],
          source: 'live',
        },
      })
    }

    return {
      found: detections.some((d) => d.found) || Boolean(primary?.found),
      plate: primary?.plate || plate,
      ocrConfidence: primary && 'ocrConfidence' in primary ? Number(primary.ocrConfidence ?? 0) : (cv.ocrConfidence ?? 0),
      taxStatus: primary?.taxStatus ?? null,
      vehicle: primary?.vehicle ?? null,
      source: 'live',
      note: cv.note || '',
      debug: cv.debug ?? null,
      detections,
      establishesViolation: false,
    }
  })
}
