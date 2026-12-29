import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Db } from 'mongodb'
import { PERMISSIONS, ROLE_PERMISSIONS } from '@somgov/shared'
import { repoRoot } from './http'
import { hashPassword } from './password'

export const DEMO_PASSWORD = 'Mogadishu#Demo1'

const now = () => new Date().toISOString()

/** Set by ensureIndexes for the duration of one call. Shared databases never get indexes dropped. */
let indexPolicy: { dropConflicting: boolean; conflicts: string[] } = { dropConflicting: false, conflicts: [] }

async function ensureIndex(
  db: Db,
  collection: string,
  keys: Record<string, 1 | -1 | '2dsphere' | 'text'>,
  options: Record<string, unknown> = {},
) {
  try {
    await db.collection(collection).createIndex(keys, options)
  } catch (error: any) {
    // IndexOptionsConflict / IndexKeySpecsConflict — drop and recreate with desired options
    if (error?.code === 85 || error?.code === 86) {
      if (!indexPolicy.dropConflicting) {
        // Shared database: report, never drop an existing index automatically.
        indexPolicy.conflicts.push(`${collection} ${JSON.stringify(keys)} conflicts with an existing index`)
        return
      }
      const name = error?.errmsg?.match(/name:\s*"([^"]+)"/)?.[1]
        || Object.entries(keys).map(([k, v]) => `${k}_${v}`).join('_')
      try {
        await db.collection(collection).dropIndex(name)
      } catch {
        /* ignore missing */
      }
      await db.collection(collection).createIndex(keys, options)
      return
    }
    throw error
  }
}

/**
 * `destructive: true` is only for disposable local databases (tests, local demo, local dev seed): it may drop a
 * conflicting index, delete simulated detection seeds and close abandoned uploads. On any shared database it must be
 * false (the default): nothing is deleted or rewritten, and index conflicts are returned for a person to resolve.
 */
export async function ensureIndexes(db: Db, options: { destructive?: boolean } = {}): Promise<{ conflicts: string[] }> {
  const destructive = options.destructive === true
  indexPolicy = { dropConflicting: destructive, conflicts: [] }
  await ensureIndex(db, 'users', { email: 1 }, { unique: true })
  await ensureIndex(db, 'vehicles', { 'plate.normalized': 1 }, { unique: true })
  await ensureIndex(db, 'cameras', { location: '2dsphere' })
  await ensureIndex(db, 'checkpoints', { location: '2dsphere' })
  await ensureIndex(db, 'roadSegments', { geometry: '2dsphere' })
  await ensureIndex(db, 'trafficEvents', { location: '2dsphere' })
  await ensureIndex(db, 'cameraDetections', { 'plate.normalized': 1, timestamp: -1 })
  await ensureIndex(db, 'cameraDetections', { cameraId: 1, timestamp: -1 })
  await ensureIndex(db, 'notifications', { expireAt: 1 }, { expireAfterSeconds: 0 })
  await ensureIndex(db, 'auditLogs', { at: -1 })
  await ensureIndex(db, 'visionScenes', { createdAt: -1 })
  await ensureIndex(db, 'visionScenes', { status: 1, createdAt: -1 })
  await ensureIndex(db, 'visionScenes', { cameraId: 1, createdAt: -1 })
  await ensureIndex(db, 'visionJobs', { status: 1, createdAt: 1 })
  await ensureIndex(db, 'visionJobs', { sceneId: 1 })
  await ensureIndex(db, 'cameras', { code: 1 }, { unique: true, sparse: true })
  await ensureIndex(db, 'vehicles', { source: 1, simulationEnvironment: 1 })
  await ensureIndex(db, 'vehicles', { simulationEnvironment: 1, 'plate.normalized': 1 })

  const conflicts = indexPolicy.conflicts
  if (!destructive) return { conflicts }

  // Drop simulated detection seeds — they duplicate Camera Vision MP4 analysis
  await db.collection('cameraDetections').deleteMany({ source: 'simulated' })
  await db.collection('plateDetections').deleteMany({ source: 'simulated' })

  // Unstick abandoned uploads that sat at 99% forever
  const stale = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  await db.collection('visionScenes').updateMany(
    { status: 'UPLOADING', updatedAt: { $lt: stale } },
    {
      $set: {
        status: 'FAILED',
        error: 'Upload abandoned (timed out)',
        progressMessage: 'Upload abandoned',
        updatedAt: new Date().toISOString(),
      },
    },
  )
  return { conflicts }
}

function point(coordinates: number[]) {
  return { type: 'Point', coordinates }
}

export async function seed(db: Db, options: { geoFile?: string; password?: string } = {}) {
  const stamped = now()
  const geo = JSON.parse(await readFile(options.geoFile ?? path.join(repoRoot(), 'data', 'geo', 'mogadishu.json'), 'utf8'))
  const passwordHash = await hashPassword(options.password ?? DEMO_PASSWORD)

  const users = [
    { _id: 'user-super', name: 'Hodan Warsame', email: 'super@somgov.so', role: 'SUPER_ADMIN', districts: [], checkpointIds: [], ministryIds: [] },
    { _id: 'user-admin', name: 'Yusuf Abdi', email: 'admin@somgov.so', role: 'ADMIN', districts: [], checkpointIds: [], ministryIds: ['min-finance', 'min-transport'] },
    { _id: 'user-traffic', name: 'Amina Omar', email: 'traffic@somgov.so', role: 'TRAFFIC_USER', districts: ['Hodan', 'Wadajir', 'Wardhigley'], checkpointIds: [], ministryIds: ['min-transport'] },
    { _id: 'user-checkpoint', name: 'Liban Hassan', email: 'checkpoint@somgov.so', role: 'CHECKPOINT_USER', districts: ['Hodan'], checkpointIds: ['cp-km4'], ministryIds: ['min-transport'] },
    { _id: 'user-public', name: 'Public Visitor', email: 'public@somgov.so', role: 'PUBLIC', districts: [], checkpointIds: [], ministryIds: [] },
  ].map((user) => ({
    ...user,
    passwordHash,
    disabled: false,
    mfaEnabled: false,
    mfaSecret: null,
    sessionVersion: 0,
    loginHistory: [],
    createdAt: stamped,
    source: 'simulated',
  }))

  const owners = [
    { _id: 'own-amina', name: 'Amina Hassan', phone: '+252611110001', district: 'Hodan', verificationCode: '482199', source: 'simulated' },
    { _id: 'own-farah', name: 'Farah Mohamed', phone: '+252611110002', district: 'Wadajir', verificationCode: '229044', source: 'simulated' },
    { _id: 'own-sahra', name: 'Sahra Ali', phone: '+252611110003', district: 'Hamar Weyne', verificationCode: '100211', source: 'simulated' },
    { _id: 'own-omar', name: 'Omar Yusuf', phone: '+252611110004', district: 'Hodan', verificationCode: '440288', source: 'simulated' },
    { _id: 'own-gov', name: 'Banaadir Fleet Desk', phone: '+252611110005', district: 'Wardhigley', verificationCode: '778100', source: 'simulated' },
    { _id: 'own-shop', name: 'Hodan Trading', phone: '+252611110006', district: 'Hodan', verificationCode: '150399', source: 'simulated' },
    { _id: 'own-live', name: 'Live Demo Owner', phone: '+252611110007', district: 'Hodan', verificationCode: '391001', source: 'simulated' },
  ]

  const vehicles = [
    { _id: 'veh-mgd4821', plate: 'MGD-4821', category: 'car', color: 'white', district: 'Hodan', ownerId: 'own-amina', status: 'active' },
    { _id: 'veh-bn2290', plate: 'BN-2290', category: 'truck', color: 'red', district: 'Wadajir', ownerId: 'own-farah', status: 'active' },
    { _id: 'veh-so10021', plate: 'SO-10021', category: 'motorcycle', color: 'black', district: 'Hamar Weyne', ownerId: 'own-sahra', status: 'active' },
    { _id: 'veh-hj4402', plate: 'HJ-4402', category: 'bajaj', color: 'yellow', district: 'Hodan', ownerId: 'own-omar', status: 'active' },
    { _id: 'veh-dg7781', plate: 'DG-7781', category: 'government', color: 'white', district: 'Wardhigley', ownerId: 'own-gov', status: 'active' },
    { _id: 'veh-wz1503', plate: 'WZ-1503', category: 'commercial', color: 'blue', district: 'Hodan', ownerId: 'own-shop', status: 'suspended' },
    { _id: 'veh-m3l91', plate: 'M3L91', category: 'car', color: 'silver', district: 'Hodan', ownerId: 'own-live', status: 'active' },
  ].map((vehicle) => ({
    _id: vehicle._id,
    plate: {
      raw: vehicle.plate,
      normalized: vehicle.plate.replace(/[^A-Z0-9]/g, ''),
    },
    category: vehicle.category,
    color: vehicle.color,
    district: vehicle.district,
    ownerId: vehicle.ownerId,
    status: vehicle.status,
    recordStatus: vehicle._id === 'veh-mgd4821' ? 'validated' : 'recorded',
    investigation: null,
    registrationHistory: [
      { at: stamped, action: 'registered', by: 'user-admin', reason: 'Sample registry import' },
      ...(vehicle.status === 'suspended'
        ? [{ at: stamped, action: 'suspended', by: 'user-admin', reason: 'Sample hold pending documents' }]
        : []),
    ],
    source: 'simulated',
    createdAt: stamped,
    updatedAt: stamped,
  }))

  const licenses = [
    { _id: 'lic-mgd', vehicleId: 'veh-mgd4821', licenseNumber: 'LIC-4821', issuedAt: '2025-11-01T00:00:00.000Z', expiresAt: '2026-11-01T00:00:00.000Z', status: 'valid' },
    { _id: 'lic-bn', vehicleId: 'veh-bn2290', licenseNumber: 'LIC-2290', issuedAt: '2026-01-01T00:00:00.000Z', expiresAt: '2027-08-01T00:00:00.000Z', status: 'valid' },
    { _id: 'lic-hj', vehicleId: 'veh-hj4402', licenseNumber: 'LIC-4402', issuedAt: '2026-02-01T00:00:00.000Z', expiresAt: '2027-02-01T00:00:00.000Z', status: 'valid' },
    { _id: 'lic-dg', vehicleId: 'veh-dg7781', licenseNumber: 'LIC-7781', issuedAt: '2026-03-01T00:00:00.000Z', expiresAt: '2027-03-01T00:00:00.000Z', status: 'valid' },
    { _id: 'lic-wz', vehicleId: 'veh-wz1503', licenseNumber: 'LIC-1503', issuedAt: '2025-01-01T00:00:00.000Z', expiresAt: '2026-01-01T00:00:00.000Z', status: 'valid' },
    { _id: 'lic-m3l91', vehicleId: 'veh-m3l91', licenseNumber: 'LIC-M3L91', issuedAt: '2026-01-15T00:00:00.000Z', expiresAt: '2027-01-15T00:00:00.000Z', status: 'valid' },
  ].map((license) => ({ ...license, source: 'simulated' }))

  const assessments = [
    { _id: 'tax-mgd', vehicleId: 'veh-mgd4821', amount: 120, dueAt: '2026-11-15T00:00:00.000Z', period: '2026' },
    { _id: 'tax-bn', vehicleId: 'veh-bn2290', amount: 340, dueAt: '2026-10-01T00:00:00.000Z', period: '2026' },
    { _id: 'tax-hj', vehicleId: 'veh-hj4402', amount: 60, dueAt: '2026-12-01T00:00:00.000Z', period: '2026' },
    { _id: 'tax-dg', vehicleId: 'veh-dg7781', amount: 0.01, dueAt: '2026-12-31T00:00:00.000Z', period: '2026' },
    { _id: 'tax-wz', vehicleId: 'veh-wz1503', amount: 200, dueAt: '2026-06-01T00:00:00.000Z', period: '2026' },
    { _id: 'tax-m3l91', vehicleId: 'veh-m3l91', amount: 95, dueAt: '2026-12-20T00:00:00.000Z', period: '2026' },
  ].map((row) => ({ ...row, source: 'simulated', createdAt: stamped }))

  const payments = [
    { _id: 'pay-mgd', vehicleId: 'veh-mgd4821', assessmentId: 'tax-mgd', amount: 120, method: 'mobile', reference: 'EVC-4821', verified: true },
    { _id: 'pay-hj', vehicleId: 'veh-hj4402', assessmentId: 'tax-hj', amount: 60, method: 'cash', reference: 'RCPT-4402', verified: true },
    { _id: 'pay-dg', vehicleId: 'veh-dg7781', assessmentId: 'tax-dg', amount: 0.01, method: 'waived', reference: 'GOV-7781', verified: true },
    { _id: 'pay-bn-part', vehicleId: 'veh-bn2290', assessmentId: 'tax-bn', amount: 40, method: 'bank', reference: 'BNK-2290', verified: true },
    { _id: 'pay-m3l91', vehicleId: 'veh-m3l91', assessmentId: 'tax-m3l91', amount: 95, method: 'mobile', reference: 'EVC-M3L91', verified: true },
  ].map((row) => ({ ...row, source: 'simulated', paidAt: '2026-09-12T09:00:00.000Z' }))

  const cameras = geo.cameras.map((camera: any) => ({
    _id: camera.id,
    name: camera.name,
    code: camera.code,
    address: camera.address,
    district: camera.district,
    location: point(camera.coordinates),
    type: camera.type,
    feedType: camera.feedType,
    connectionStatus: camera.status,
    liveFeedStatus: camera.status === 'online' ? 'available' : camera.status === 'degraded' ? 'degraded' : 'outage',
    lastSuccessfulConnection: camera.status === 'offline' ? '2026-12-01T08:00:00.000Z' : stamped,
    checkpointId: camera.checkpointId,
    rtspUrl: '',
    source: camera.feedType,
    createdAt: stamped,
  }))

  const checkpoints = geo.checkpoints.map((checkpoint: any) => ({
    _id: checkpoint.id,
    name: checkpoint.name,
    district: checkpoint.district,
    address: checkpoint.address,
    location: point(checkpoint.coordinates),
    assignedUserIds: checkpoint.id === 'cp-km4' ? ['user-checkpoint'] : [],
    cameraIds: checkpoint.cameraIds,
    status: 'active',
    createdAt: stamped,
    source: 'simulated',
  }))

  const segments = geo.segments.map((segment: any, index: number) => ({
    _id: segment.id,
    name: segment.name,
    district: segment.district,
    geometry: segment.geometry,
    source: 'simulated',
    baseScore: [0.2, 0.55, 0.72, 0.3, 0.4, 0.15, 0.62, 0.84, 0.28, 0.48][index] ?? 0.3,
  }))

  const observations = segments.map((segment: any) => ({
    _id: `obs-${segment._id}`,
    segmentId: segment._id,
    counts: { car: 12, motorcycle: 8, bajaj: 6, bus: 2, truck: 1 },
    density: segment.baseScore,
    queueLength: Math.round(segment.baseScore * 20),
    congestion: segment.baseScore >= 0.7 ? 'RED' : segment.baseScore >= 0.45 ? 'ORANGE' : segment.baseScore >= 0.25 ? 'YELLOW' : 'GREEN',
    score: segment.baseScore,
    timestamp: stamped,
    source: 'simulated',
  }))

  await db.collection('roles').insertMany(
    Object.entries(ROLE_PERMISSIONS).map(([role, permissions]) => ({ _id: role, permissions, source: 'simulated' })),
  )
  await db.collection('permissions').insertMany(PERMISSIONS.map((name) => ({ _id: name, name })))
  await db.collection('users').insertMany(users)
  await db.collection('vehicleOwners').insertMany(owners)
  await db.collection('vehicles').insertMany(vehicles)
  await db.collection('vehicleLicenses').insertMany(licenses)
  await db.collection('taxAssessments').insertMany(assessments)
  await db.collection('taxPayments').insertMany(payments)
  await db.collection('cameras').insertMany(cameras)
  await db.collection('checkpoints').insertMany(checkpoints)
  await db.collection('roadSegments').insertMany(segments)
  await db.collection('trafficObservations').insertMany(observations)
  // Do NOT seed cameraDetections / plateDetections — they duplicate Camera Vision results
  // and pollute Traffic / Live as if plates were already verified from MP4.
  await db.collection('trafficEvents').insertOne({
    _id: 'evt-zoobe',
    segmentId: 'seg-zoobe',
    type: 'blockage',
    note: 'Sample blockage near Zoobe. Subject to validation.',
    validation: 'subject to validation',
    location: point([45.3182, 2.0412]),
    district: 'Hodan',
    status: 'open',
    source: 'simulated',
    at: stamped,
  })
  await db.collection('notifications').insertOne({
    _id: 'ntf-km4',
    userId: 'user-checkpoint',
    checkpointId: 'cp-km4',
    title: 'KM4 checkpoint online',
    body: 'Checkpoint desk is ready. Upload CCTV in Camera Vision to verify plates from video.',
    read: false,
    source: 'simulated',
    at: stamped,
    expireAt: new Date(Date.now() + 90 * 86400000),
  })
  await db.collection('settings').insertOne({
    _id: 'system',
    aiModel: process.env.OPENROUTER_MODEL || 'openai/gpt-4o-mini',
    retentionDays: Number(process.env.RETENTION_DAYS || 90),
    trafficSimulator: true,
    notifyEmail: '',
  })
  await db.collection('auditLogs').insertOne({
    _id: 'audit-seed',
    actorId: 'system',
    actorRole: 'system',
    action: 'seed',
    resource: 'database',
    resourceId: null,
    before: null,
    after: { users: users.length, vehicles: vehicles.length },
    ip: '',
    at: stamped,
    meta: { source: 'simulated' },
  })
}
