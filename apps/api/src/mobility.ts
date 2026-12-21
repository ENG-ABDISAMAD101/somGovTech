import { randomUUID } from 'node:crypto'
import type { Db } from 'mongodb'
import { forecastSeries, observationFromCounts, scoreToLevel, type DataSource } from '@somgov/shared'
import type { FastifyInstance } from 'fastify'
import { writeAudit } from './audit'
import { currentLicense, rollupTax } from './domain'
import { HttpError } from './http'
import { maybeAlertTaxDueWhatsApp } from './ultramsg'

export async function ingestDetection(
  app: FastifyInstance,
  input: {
    cameraId: string
    plateRaw: string
    vehicleClass: string
    detectionConfidence: number
    ocrConfidence: number
    source: DataSource
    imageKey?: string
    timestamp?: string
    trackId?: string
  },
  actor: { id: string; role: string },
  ip = '',
) {
  const camera = await app.db.collection('cameras').findOne({ _id: input.cameraId })
  if (!camera) throw new HttpError(404, 'Camera not found', 'NOT_FOUND')
  if (camera.connectionStatus === 'offline' || camera.liveFeedStatus === 'outage') {
    throw new HttpError(409, 'Camera outage. Detection was not created.', 'CAMERA_OUTAGE')
  }
  const normalized = input.plateRaw.toUpperCase().replace(/[^A-Z0-9]/g, '')
  const threshold = Number(process.env.OCR_CONFIDENCE_THRESHOLD || 0.75)
  const lowConfidence = input.ocrConfidence < threshold
  const vehicle = lowConfidence ? null : await app.db.collection('vehicles').findOne({ 'plate.normalized': normalized })
  let taxStatus: string | null = null
  let licenseStatus: string | null = null
  if (vehicle) {
    taxStatus = (await rollupTax(app.db, vehicle._id)).taxStatus
    licenseStatus = (await currentLicense(app.db, vehicle._id)).licenseStatus
  }
  const id = randomUUID()
  const timestamp = input.timestamp ?? new Date().toISOString()
  const detection = {
    _id: id,
    vehicleId: vehicle?._id ?? null,
    plate: { raw: input.plateRaw, normalized },
    vehicleClass: input.vehicleClass,
    cameraId: camera._id,
    district: camera.district,
    checkpointId: camera.checkpointId ?? null,
    location: camera.location,
    timestamp,
    detectionConfidence: input.detectionConfidence,
    ocrConfidence: input.ocrConfidence,
    taxStatus,
    licenseStatus,
    imageKey: input.imageKey ?? null,
    trackId: input.trackId ?? null,
    reviewStatus: lowConfidence || !vehicle ? 'needs_review' : 'pending',
    registry: lowConfidence ? 'unmatched' : vehicle ? 'matched' : 'missing',
    establishesViolation: false,
    source: input.source,
  }
  await app.db.collection('cameraDetections').insertOne(detection)
  await app.db.collection('plateDetections').insertOne({
    _id: randomUUID(),
    detectionId: id,
    raw: input.plateRaw,
    normalized,
    confidence: input.ocrConfidence,
    reviewStatus: detection.reviewStatus,
    source: input.source,
  })
  await app.db.collection('cameras').updateOne(
    { _id: camera._id },
    { $set: { lastSuccessfulConnection: timestamp, connectionStatus: 'online', liveFeedStatus: 'available' } },
  )
  const note = {
    _id: randomUUID(),
    userId: null,
    checkpointId: camera.checkpointId ?? null,
    district: camera.district,
    title: 'Vehicle detection',
    body: `${input.plateRaw} at ${camera.name}`,
    detectionId: id,
    read: false,
    source: input.source,
    at: timestamp,
    expireAt: new Date(Date.now() + 30 * 86400000),
  }
  await app.db.collection('notifications').insertOne(note)
  await app.bus.publish('detections', detection)
  await app.bus.publish('alerts', note)
  await writeAudit(app.db, actor, { action: 'detection:create', resource: 'cameraDetection', resourceId: id, after: detection }, ip)

  // Live + Traffic (recorded): tax RED → WhatsApp + checkpoint. Simulated/demo never.
  if (taxStatus === 'RED' && vehicle && (input.source === 'live' || input.source === 'recorded')) {
    void maybeAlertTaxDueWhatsApp(app.db, {
      plateRaw: input.plateRaw,
      plateNormalized: normalized,
      taxStatus,
      vehicleId: String(vehicle._id),
      detectionId: id,
      cameraId: String(camera._id),
      source: input.source,
      bus: app.bus,
    }).catch((err) => {
      app.log.warn({ err }, 'tax-due alert failed')
    })
  }

  return detection
}

function haversine(a: number[], b: number[]) {
  const toRad = (value: number) => (value * Math.PI) / 180
  const dLat = toRad(b[1] - a[1])
  const dLon = toRad(b[0] - a[0])
  const lat1 = toRad(a[1])
  const lat2 = toRad(b[1])
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h))
}

export async function findRoute(db: Db, origin: [number, number], destination: [number, number]) {
  if (process.env.OSRM_URL) {
    try {
      const url = `${process.env.OSRM_URL.replace(/\/$/, '')}/route/v1/driving/${origin[0]},${origin[1]};${destination[0]},${destination[1]}?overview=full&geometries=geojson`
      const response = await fetch(url, { signal: AbortSignal.timeout(2500) })
      if (response.ok) {
        const json = (await response.json()) as { routes?: Array<{ geometry?: { coordinates: number[][] }; distance?: number }> }
        const route = json.routes?.[0]
        if (route?.geometry) {
          return { coordinates: route.geometry.coordinates, distanceKm: (route.distance ?? 0) / 1000, source: 'live' as const, engine: 'osrm' }
        }
      }
    } catch {
      // Fall through to the labeled demo graph.
    }
  }
  const segments = await db.collection('roadSegments').find().toArray()
  const nodes = new Map<string, { id: string; coord: number[] }>()
  const edges: Array<{ from: string; to: string; weight: number; coords: number[][] }> = []
  const key = (coord: number[]) => `${coord[0].toFixed(4)},${coord[1].toFixed(4)}`
  for (const segment of segments) {
    const coords = segment.geometry.coordinates as number[][]
    for (let i = 0; i < coords.length - 1; i++) {
      const from = key(coords[i])
      const to = key(coords[i + 1])
      nodes.set(from, { id: from, coord: coords[i] })
      nodes.set(to, { id: to, coord: coords[i + 1] })
      const weight = haversine(coords[i], coords[i + 1])
      edges.push({ from, to, weight, coords: [coords[i], coords[i + 1]] })
      edges.push({ from: to, to: from, weight, coords: [coords[i + 1], coords[i]] })
    }
  }
  const nearest = (target: number[]) =>
    [...nodes.values()].sort((a, b) => haversine(a.coord, target) - haversine(b.coord, target))[0]
  const start = nearest(origin)
  const end = nearest(destination)
  if (!start || !end) {
    return { coordinates: [origin, destination], distanceKm: haversine(origin, destination), source: 'simulated' as const, engine: 'demo-graph' }
  }
  const dist = new Map<string, number>([[start.id, 0]])
  const prev = new Map<string, string>()
  const queue = new Set(nodes.keys())
  while (queue.size) {
    let current: string | null = null
    let best = Infinity
    for (const id of queue) {
      const value = dist.get(id) ?? Infinity
      if (value < best) {
        best = value
        current = id
      }
    }
    if (current == null || best === Infinity) break
    queue.delete(current)
    if (current === end.id) break
    for (const edge of edges.filter((edge) => edge.from === current)) {
      const next = (dist.get(current) ?? Infinity) + edge.weight
      if (next < (dist.get(edge.to) ?? Infinity)) {
        dist.set(edge.to, next)
        prev.set(edge.to, current)
      }
    }
  }
  const path: string[] = []
  let cursor: string | undefined = end.id
  while (cursor) {
    path.push(cursor)
    cursor = prev.get(cursor)
  }
  path.reverse()
  const coordinates = path.map((id) => nodes.get(id)!.coord)
  return {
    coordinates: coordinates.length > 1 ? coordinates : [origin, destination],
    distanceKm: dist.get(end.id) ?? haversine(origin, destination),
    source: 'simulated' as const,
    engine: 'demo-graph',
    note: 'Demo routing graph of major Mogadishu roads. Connect OSRM for the full network.',
  }
}

export function startSimulator(app: FastifyInstance) {
  const timer = setInterval(async () => {
    try {
      const settings = await app.db.collection('settings').findOne({ _id: 'system' })
      if (settings && settings.trafficSimulator === false) return
      const segments = await app.db.collection('roadSegments').find().toArray()
      for (const segment of segments) {
        const wobble = Math.sin(Date.now() / 20000 + segment.name.length) * 0.08
        const score = Math.min(1, Math.max(0, Number(segment.baseScore ?? 0.3) + wobble))
        const counts = {
          car: 8 + Math.round(score * 18),
          motorcycle: 4 + Math.round(score * 10),
          bajaj: 3 + Math.round(score * 8),
          bus: Math.round(score * 4),
          truck: Math.round(score * 3),
        }
        const metrics = observationFromCounts(counts, Math.round(score * 24))
        const observation = {
          _id: randomUUID(),
          segmentId: segment._id,
          counts,
          density: metrics.density,
          queueLength: metrics.queueLength,
          congestion: scoreToLevel(score),
          score,
          timestamp: new Date().toISOString(),
          source: 'simulated' as const,
        }
        await app.db.collection('trafficObservations').insertOne(observation)
        await app.bus.publish('traffic', observation)
      }
    } catch (error) {
      app.log.error(error)
    }
  }, 8000)
  timer.unref?.()
  return () => clearInterval(timer)
}

export async function forecastSegment(db: Db, segmentId: string) {
  const history = await db
    .collection('trafficObservations')
    .find({ segmentId })
    .sort({ timestamp: 1 })
    .limit(12)
    .toArray()
  return forecastSeries(history.map((row) => Number(row.score ?? 0)))
}
