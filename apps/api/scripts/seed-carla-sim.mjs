/**
 * Seed CARLA simulation vehicles directly into Mongo (isolated, source=simulated).
 * Usage: node apps/api/scripts/seed-carla-sim.mjs
 * Loads MONGO_URL from repo .env — never prints secrets.
 */
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { MongoClient } from 'mongodb'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const envText = readFileSync(resolve(root, '.env'), 'utf8')
const mongoUrl = envText
  .split(/\r?\n/)
  .map((l) => l.trim())
  .find((l) => l.startsWith('MONGO_URL='))
  ?.slice('MONGO_URL='.length)
if (!mongoUrl) throw new Error('MONGO_URL missing in .env')

function normalizePlate(p) {
  return String(p).toUpperCase().replace(/[^A-Z0-9]/g, '')
}

const SIM_PLATES = [
  { plate: 'MOG-1024', tax: 'GREEN', license: 'valid' },
  { plate: 'MOG-2045', tax: 'RED', license: 'valid' },
  { plate: 'MOG-3108', tax: 'GREEN', license: 'expired' },
  { plate: 'MOG-4512', tax: 'RED', license: 'expired' },
  { plate: 'MOG-5620', tax: 'GREEN', license: 'valid' },
  { plate: 'MOG-6731', tax: 'GRAY', license: 'valid' },
  { plate: 'MOG-7842', tax: 'GREEN', license: 'valid' },
  { plate: 'MOG-8953', tax: 'RED', license: 'valid' },
  { plate: 'MOG-9064', tax: 'GREEN', license: 'expired' },
  { plate: 'MOG-1175', tax: 'GREEN', license: 'valid' },
  { plate: 'MOG-2286', tax: 'RED', license: 'valid' },
  { plate: 'MOG-3397', tax: 'GREEN', license: 'valid' },
  { plate: 'MOG-4408', tax: 'GRAY', license: 'unknown' },
  { plate: 'MOG-5519', tax: 'GREEN', license: 'valid' },
  { plate: 'MOG-6621', tax: 'RED', license: 'valid' },
]

const client = new MongoClient(mongoUrl, { serverSelectionTimeoutMS: 20_000 })
await client.connect()
const db = client.db()
const ownerId = 'carla-sim-owner'
await db.collection('vehicleOwners').updateOne(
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

await db.collection('cameras').updateOne(
  { _id: 'cam-cctv-01' },
  {
    $set: {
      _id: 'cam-cctv-01',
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

const created = []
for (const row of SIM_PLATES) {
  const normalized = normalizePlate(row.plate)
  const vehicleId = randomUUID()
  await db.collection('vehicles').updateOne(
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
      $setOnInsert: { _id: vehicleId, createdAt: new Date().toISOString(), registrationHistory: [] },
    },
    { upsert: true },
  )
  const vehicle = await db.collection('vehicles').findOne({ 'plate.normalized': normalized })
  await db.collection('taxAssessments').deleteMany({ vehicleId: vehicle._id, simulationEnvironment: 'carla' })
  await db.collection('taxPayments').deleteMany({ vehicleId: vehicle._id, simulationEnvironment: 'carla' })
  await db.collection('vehicleLicenses').deleteMany({ vehicleId: vehicle._id, simulationEnvironment: 'carla' })
  if (row.tax !== 'GRAY') {
    const assessmentId = randomUUID()
    await db.collection('taxAssessments').insertOne({
      _id: assessmentId,
      vehicleId: vehicle._id,
      amount: 100,
      dueAt: new Date(Date.now() + 30 * 86400000).toISOString(),
      period: '2026-Q1-SIM',
      source: 'simulated',
      simulationEnvironment: 'carla',
    })
    if (row.tax === 'GREEN') {
      await db.collection('taxPayments').insertOne({
        _id: randomUUID(),
        vehicleId: vehicle._id,
        assessmentId,
        amount: 100,
        method: 'sim',
        reference: `SIM-${normalized}`,
        verified: true,
        paidAt: new Date().toISOString(),
        source: 'simulated',
        simulationEnvironment: 'carla',
      })
    }
  }
  if (row.license !== 'unknown') {
    await db.collection('vehicleLicenses').insertOne({
      _id: randomUUID(),
      vehicleId: vehicle._id,
      licenseNumber: `SIM-LIC-${normalized}`,
      issuedAt: new Date(Date.now() - 200 * 86400000).toISOString(),
      expiresAt:
        row.license === 'expired'
          ? new Date(Date.now() - 40 * 86400000).toISOString()
          : new Date(Date.now() + 365 * 86400000).toISOString(),
      status: 'valid',
      source: 'simulated',
      simulationEnvironment: 'carla',
    })
  }
  created.push(row.plate)
}

await db.collection('vehicles').createIndex({ source: 1, simulationEnvironment: 1 })
await db.collection('vehicles').createIndex({ simulationEnvironment: 1, 'plate.normalized': 1 })
console.log(JSON.stringify({ ok: true, source: 'simulated', simulationEnvironment: 'carla', plates: created }, null, 2))
await client.close()
