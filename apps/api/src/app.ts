import cors from '@fastify/cors'
import helmet from '@fastify/helmet'
import jwt from '@fastify/jwt'
import multipart from '@fastify/multipart'
import rateLimit from '@fastify/rate-limit'
import websocket from '@fastify/websocket'
import Fastify, { type FastifyInstance } from 'fastify'
import { MongoClient, type Db } from 'mongodb'
import { ZodError } from 'zod'
import { hasPermission } from '@somgov/shared'
import { createBus, type EventBus } from './bus'
import { requireUser } from './guard'
import { HttpError } from './http'
import { ensureIndexes, seed } from './seed'
import { assertDemoModeSafe, demoRoot, isDemoMode, removeTestRoot, testDbName, testRoot } from './test-env'
import { syncAdminAccount } from './admin-account'
import { isRemoteTarget, parseMongoTarget, sanitizeTarget } from './cloud-guard'
import { createStorage, type ObjectStorage } from './storage'
import { registerAuth, registerRefresh } from './routes/auth'
import { registerMobility } from './routes/mobility'
import { registerRecords } from './routes/records'
import { registerSystem } from './routes/system'
import { registerVision } from './routes/vision'
import { registerCvFrames } from './routes/cv-frames'

/** Fictional camera/checkpoint/road fixture. Tests never read the repo `data/geo` folder. */
const TEST_GEO_FILE = new URL('./__fixtures__/geo-test.json', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')

async function connectMongo(): Promise<{ db: Db; mode: 'server' | 'ephemeral'; close: () => Promise<void> }> {
  assertDemoModeSafe()
  if (process.env.NODE_ENV !== 'test' && !isDemoMode() && process.env.MONGO_URL) {
    let failure: unknown
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const client = new MongoClient(process.env.MONGO_URL, {
        serverSelectionTimeoutMS: 15_000,
        connectTimeoutMS: 15_000,
      })
      try {
        await client.connect()
        await client.db().command({ ping: 1 })
        const dbName = process.env.MONGO_URL.split('/').pop()?.split('?')[0] || 'somgov'
        return { db: client.db(dbName || 'somgov'), mode: 'server', close: () => client.close() }
      } catch (error) {
        failure = error
        await client.close().catch(() => undefined)
        console.warn(`MongoDB connection attempt ${attempt} of 5 failed`)
      }
    }
    // Never swap in an empty local database behind the operator's back: records would seem to vanish.
    // A remote (cloud) database never falls back to a local one, whatever ALLOW_EPHEMERAL_MONGO says.
    if (process.env.NODE_ENV === 'production' || process.env.ALLOW_EPHEMERAL_MONGO !== '1' || isRemoteTarget(process.env.MONGO_URL)) {
      throw new Error(`Cannot reach MongoDB at ${sanitizeTarget(parseMongoTarget(process.env.MONGO_URL))}. Not falling back to a local database.`, { cause: failure })
    }
  }
  if (process.env.NODE_ENV === 'production') throw new Error('MONGO_URL is required in production')
  const { MongoMemoryServer } = await import('mongodb-memory-server')
  const path = await import('node:path')
  const fs = await import('node:fs')
  const { repoRoot } = await import('./http')
  // Persist ephemeral DB under data/ so API restarts do not wipe vision scenes mid-validation.
  // Tests never share it: they use a unique temp folder and database name that are removed on close.
  const isTest = process.env.NODE_ENV === 'test'
  const dbPath = isTest ? path.join(testRoot(), 'mongo') : isDemoMode() ? path.join(demoRoot(), 'mongo') : path.join(repoRoot(), 'data', 'mongo-ephemeral')
  fs.mkdirSync(dbPath, { recursive: true })
  const memory = await MongoMemoryServer.create({
    instance: { dbPath, storageEngine: 'wiredTiger', launchTimeout: 120_000 },
    binary: { version: process.env.MONGOMS_VERSION || '7.0.24' },
  })
  const client = new MongoClient(memory.getUri())
  await client.connect()
  return {
    db: client.db(isTest ? testDbName() : isDemoMode() ? 'somgov_demo' : 'somgov'),
    mode: 'ephemeral',
    close: async () => {
      await client.close()
      await memory.stop()
      if (isTest) removeTestRoot()
    },
  }
}

export async function buildApp() {
  const mongo = await connectMongo()
  const bus = await createBus()
  const storage = await createStorage()
  const app = Fastify({ logger: process.env.NODE_ENV === 'test' ? false : { level: 'info' }, trustProxy: true })
  const secret = process.env.JWT_SECRET || (process.env.NODE_ENV === 'production' ? '' : 'dev-only-change-me')
  if (!secret) throw new Error('JWT_SECRET is required')

  app.decorate('db', mongo.db)
  app.decorate('bus', bus)
  app.decorate('storage', storage)
  app.decorate('runtime', { mongoMode: mongo.mode, redisMode: bus.mode, storageMode: storage.mode })
  app.decorate('requireUser', requireUser())

  await app.register(cors, { origin: true, credentials: true })
  // cross-origin: web ( :3000 ) embeds API media ( :4000 ) in <video src> â€” same-origin CORP blocks that
  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
  await app.register(jwt, { secret })
  await app.register(multipart, { limits: { fileSize: 50 * 1024 * 1024 } })
  await app.register(rateLimit, { global: true, max: process.env.NODE_ENV === 'test' ? 10000 : 300, timeWindow: '1 minute' })
  await app.register(websocket)

  app.removeContentTypeParser('application/json')
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    try {
      const text = typeof body === 'string' ? body : ''
      ;(request as { rawBody?: string }).rawBody = text
      done(null, text ? JSON.parse(text) : {})
    } catch (error) {
      done(error as Error, undefined)
    }
  })

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ZodError) {
      return reply.code(400).send({ error: { code: 'VALIDATION', message: 'Check the form', details: error.flatten() } })
    }
    if (error instanceof HttpError) {
      return reply.code(error.status).send({ error: { code: error.code, message: error.message } })
    }
    const status = (error as { statusCode?: number }).statusCode
    if (status && status < 500) {
      return reply.code(status).send({ error: { code: 'BAD_REQUEST', message: error instanceof Error ? error.message : 'Bad request' } })
    }
    if (process.env.NODE_ENV !== 'test') request.log.error(error)
    return reply.code(500).send({ error: { code: 'INTERNAL', message: 'Something went wrong' } })
  })

  // Destructive maintenance (dropping conflicting indexes, deleting simulated seeds) is for disposable local databases only.
  const { conflicts } = await ensureIndexes(mongo.db, { destructive: process.env.NODE_ENV === 'test' || isDemoMode() || mongo.mode === 'ephemeral' })
  for (const note of conflicts) console.warn(`Index conflict left unchanged: ${note}`)
  // Fictional demo data is for tests and the explicit SOMGOV_DEMO mode only. A real database gets the .env administrator, nothing invented.
  if (process.env.NODE_ENV === 'test' || isDemoMode()) {
    if ((await mongo.db.collection('users').countDocuments()) === 0) await seed(mongo.db, { geoFile: TEST_GEO_FILE })
  } else {
    await syncAdminAccount(mongo.db)
  }

  await registerAuth(app)
  await registerRefresh(app)
  await registerRecords(app)
  await registerMobility(app)
  await registerVision(app)
  await registerCvFrames(app)
  await registerSystem(app)
  registerSocket(app)

  app.addHook('onClose', async () => {
    await mongo.close()
  })
  return app
}

function registerSocket(app: FastifyInstance) {
  app.get('/ws', { websocket: true }, (socket, request) => {
    const token = new URL(request.url, 'http://localhost').searchParams.get('token')
    if (!token) {
      socket.close()
      return
    }
    let payload: { sub: string; mfa?: boolean; sv?: number }
    try {
      payload = app.jwt.verify(token) as typeof payload
    } catch {
      socket.close()
      return
    }
    if (payload.mfa) {
      socket.close()
      return
    }
    void app.db.collection('users').findOne({ _id: payload.sub }).then((doc) => {
      if (!doc || doc.disabled || (doc.sessionVersion ?? 0) !== (payload.sv ?? 0)) {
        socket.close()
        return
      }
      const unsubscribe = app.bus.subscribe((channel, event) => {
        if (!canSee(doc.role, { districts: doc.districts ?? [], checkpointIds: doc.checkpointIds ?? [] }, channel, event)) return
        if (socket.readyState === 1) socket.send(JSON.stringify({ type: channel, payload: event }))
      })
      socket.on('close', unsubscribe)
      socket.send(JSON.stringify({ type: 'hello', payload: { role: doc.role } }))
    })
  })
}

function canSee(role: string, doc: { districts: string[]; checkpointIds: string[] }, channel: string, event: any) {
  if (role === 'TRAFFIC_USER') return false // the Traffic page plays stored recordings only
  if (channel === 'traffic') return hasPermission(role as any, 'traffic:read') || role === 'PUBLIC'
  if (channel === 'detections' || channel === 'alerts' || channel === 'tax-alerts') {
    if (!hasPermission(role as any, 'detection:read') && role !== 'SUPER_ADMIN' && !hasPermission(role as any, 'checkpoint:operate')) {
      return false
    }
    if (role === 'TRAFFIC_USER' && event?.district && doc.districts?.length && !doc.districts.includes(event.district)) return false
    if (role === 'CHECKPOINT_USER' && event?.checkpointId && doc.checkpointIds?.length && !doc.checkpointIds.includes(event.checkpointId)) return false
    return true
  }
  return false
}

void 0 as unknown as EventBus
void 0 as unknown as ObjectStorage
