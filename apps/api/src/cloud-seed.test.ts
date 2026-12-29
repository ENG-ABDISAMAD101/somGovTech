import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { MongoClient, type Db } from 'mongodb'
import { MongoMemoryServer } from 'mongodb-memory-server'
import { CloudSeedRefusal } from './cloud-guard'
import { initializeCloudDemo } from './cloud-seed'
import { DEMO_PASSWORD, ensureIndexes } from './seed'
import { verifyPassword } from './password'

// A disposable in-memory MongoDB in its own temp folder. It only borrows the shared database's NAME so the guard can be exercised.
const GEO = new URL('./__fixtures__/geo-test.json', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const PW = 'Zx9!private-seed-pw'
let mem: MongoMemoryServer, client: MongoClient, dir: string
const fresh = async (name = 'somgov_demo_shared'): Promise<Db> => { const db = client.db(name); await db.dropDatabase(); return db }

describe('guarded cloud initialization (disposable database)', () => {
  before(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'somgov-cloudseed-'))
    mem = await MongoMemoryServer.create({ instance: { dbPath: dir, storageEngine: 'wiredTiger', launchTimeout: 120_000 }, binary: { version: process.env.MONGOMS_VERSION || '7.0.24' } })
    client = new MongoClient(mem.getUri()); await client.connect()
  })
  after(async () => {
    await client.close(); await mem.stop()
    if (path.basename(dir).startsWith('somgov-cloudseed-') && path.dirname(dir) === os.tmpdir()) rmSync(dir, { recursive: true, force: true })
  })

  it('initializes an empty database once, with the private password and fictional data', async () => {
    const db = await fresh()
    const r = await initializeCloudDemo(db, { password: PW, geoFile: GEO })
    assert.equal(r.status, 'complete')
    assert.equal(await db.collection('vehicles').countDocuments(), 7)
    const user = await db.collection('users').findOne({ email: 'super@somgov.so' })
    assert.equal(await verifyPassword(PW, user!.passwordHash), true)
    assert.equal(await verifyPassword(DEMO_PASSWORD, user!.passwordHash), false)
    assert.equal(user!.source, 'simulated')
    assert.equal((await db.collection('_seed_lock').findOne({ _id: 'init' as never }))?.status, 'complete')
  })
  it('refuses a second run and leaves every record unchanged', async () => {
    const db = await fresh(); await initializeCloudDemo(db, { password: PW, geoFile: GEO })
    const before = await db.collection('vehicles').find().toArray()
    await assert.rejects(initializeCloudDemo(db, { password: PW, geoFile: GEO }), CloudSeedRefusal)
    assert.deepEqual(await db.collection('vehicles').find().toArray(), before)
  })
  it('refuses a non-empty database without changing it', async () => {
    const db = await fresh(); await db.collection('vehicles').insertOne({ _id: 'keep' as never, plate: { normalized: 'KEEP1' } })
    await assert.rejects(initializeCloudDemo(db, { password: PW, geoFile: GEO }), /not empty/)
    assert.equal(await db.collection('vehicles').countDocuments(), 1)
    assert.equal(await db.collection('users').countDocuments(), 0)
    assert.equal(await db.listCollections({ name: '_seed_lock' }).hasNext(), false)
  })
  it('accepts a database that only has empty collections (index-only)', async () => {
    const db = await fresh(); await ensureIndexes(db, { destructive: false })
    assert.equal((await initializeCloudDemo(db, { password: PW, geoFile: GEO })).status, 'complete')
  })
  it('rejects a wrong database name and the public demo password', async () => {
    await assert.rejects(initializeCloudDemo(await fresh('somgov'), { password: PW, geoFile: GEO }), /must be "somgov_demo_shared"/)
    await assert.rejects(initializeCloudDemo(await fresh(), { password: DEMO_PASSWORD, geoFile: GEO }), /public demo password/)
    assert.equal(await client.db('somgov').collection('users').countDocuments(), 0)
  })
  it('prevents concurrent initialization: exactly one wins, the database is not doubled', async () => {
    const db = await fresh()
    const results = await Promise.allSettled([1, 2, 3].map(() => initializeCloudDemo(db, { password: PW, geoFile: GEO })))
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
    assert.equal(await db.collection('vehicles').countDocuments(), 7)
    assert.equal(await db.collection('users').countDocuments(), 5)
  })
  it('reports a partial failure without deleting what was written, and refuses a retry', async () => {
    const db = await fresh()
    await assert.rejects(initializeCloudDemo(db, { password: PW, geoFile: path.join(dir, 'missing-geo.json') }))
    assert.equal((await db.collection('_seed_lock').findOne({ _id: 'init' as never }))?.status, 'failed')
    await assert.rejects(initializeCloudDemo(db, { password: PW, geoFile: GEO }), CloudSeedRefusal)
  })

  describe('shared-database startup maintenance is non-destructive', () => {
  it('keeps simulated detections and existing records, and reports (not drops) an index conflict', async () => {
    const db = await fresh('somgov_shared_startup_test')
    await db.collection('cameraDetections').insertOne({ _id: 'd1' as never, source: 'simulated', plate: { normalized: 'AB123' } })
    await db.collection('plateDetections').insertOne({ _id: 'p1' as never, source: 'simulated' })
    await db.collection('visionScenes').insertOne({ _id: 's1' as never, status: 'UPLOADING', updatedAt: '2000-01-01T00:00:00.000Z' })
    await db.collection('notifications').createIndex({ expireAt: 1 })   // plain index; the app wants a TTL one: a conflict
    const { conflicts } = await ensureIndexes(db)                       // default = non-destructive
    assert.equal(await db.collection('cameraDetections').countDocuments(), 1)
    assert.equal(await db.collection('plateDetections').countDocuments(), 1)
    assert.equal((await db.collection('visionScenes').findOne({ _id: 's1' as never }))?.status, 'UPLOADING')
    assert.ok(conflicts.some((c) => c.startsWith('notifications')), conflicts.join(';'))
    const idx = await db.collection('notifications').indexes()
    assert.ok(idx.some((i) => i.name === 'expireAt_1' && i.expireAfterSeconds === undefined), 'existing index was not dropped')
  })
  it('destructive cleanup stays available for disposable local databases only', async () => {
    const db = await fresh('somgov_local_cleanup_test')
    await db.collection('cameraDetections').insertOne({ _id: 'd1' as never, source: 'simulated' })
    await ensureIndexes(db, { destructive: true })
    assert.equal(await db.collection('cameraDetections').countDocuments(), 0)
  })
})
})
