import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { ROLE_PERMISSIONS, homeForRole, settingsPatchSchema, userCreateSchema, userPatchSchema } from '@somgov/shared'
import { audit } from '../audit'
import { requirePermission } from '../guard'
import { HttpError, parse, pub, repoRoot } from '../http'
import { answerQuestion } from '../knowledge'
import { ingestDetection } from '../mobility'
import { hashPassword } from '../password'

const BACKUP_COLLECTIONS = [
  'users', 'roles', 'permissions', 'ministries', 'departments', 'vehicles', 'vehicleOwners', 'vehicleLicenses',
  'taxAssessments', 'taxPayments', 'cameras', 'cameraDetections', 'plateDetections', 'checkpoints', 'inspections',
  'trafficEvents', 'roadSegments', 'trafficObservations', 'documents', 'documentChunks', 'conversations', 'messages',
  'notifications', 'auditLogs', 'complaints', 'settings', 'visionScenes', 'visionJobs',
]

export async function registerSystem(app: FastifyInstance) {
  app.get('/health', async () => ({
    ok: true,
    service: 'somgov-api',
    time: new Date().toISOString(),
    mongo: app.runtime.mongoMode,
    redis: app.runtime.redisMode,
    storage: app.runtime.storageMode,
    llm: process.env.OPENROUTER_API_KEY ? 'openrouter' : 'grounded-retrieval',
  }))

  app.get('/users', { preHandler: requirePermission('user:manage') }, async () => {
    const users = await app.db.collection('users').find().project({ passwordHash: 0, mfaSecret: 0, mfaTempSecret: 0 }).toArray()
    return { users: users.map((user) => pub(user)) }
  })

  app.post('/users', { preHandler: requirePermission('user:manage') }, async (req) => {
    const body = parse(userCreateSchema, req.body)
    if (body.role === 'SUPER_ADMIN' || body.role === 'ADMIN') {
      throw new HttpError(403, 'Admin roles cannot be created from this screen.', 'FORBIDDEN')
    }
    if (await app.db.collection('users').findOne({ email: body.email.toLowerCase() })) throw new HttpError(409, 'Email already exists.', 'DUPLICATE')
    const id = randomUUID()
    const { password, ...profile } = body
    await app.db.collection('users').insertOne({
      _id: id,
      ...profile,
      email: body.email.toLowerCase(),
      passwordHash: await hashPassword(password),
      disabled: false,
      mfaEnabled: false,
      sessionVersion: 0,
      loginHistory: [],
      createdAt: new Date().toISOString(),
      source: 'live',
    })
    await audit(req, { action: 'user:create', resource: 'user', resourceId: id, after: { role: body.role, email: body.email } })
    return { id, email: body.email.toLowerCase(), role: body.role }
  })

  app.patch('/users/:id', { preHandler: requirePermission('user:manage') }, async (req) => {
    const id = (req.params as { id: string }).id
    const body = parse(userPatchSchema, req.body)
    const update: Record<string, unknown> = { ...body }
    if (body.password) {
      update.passwordHash = await hashPassword(body.password)
      delete update.password
      update.sessionVersion = ((await app.db.collection('users').findOne({ _id: id }))?.sessionVersion ?? 0) + 1
    }
    await app.db.collection('users').updateOne({ _id: id }, { $set: update })
    await audit(req, { action: 'user:update', resource: 'user', resourceId: id, after: { ...body, password: undefined } })
    return { id, ok: true }
  })

  app.post('/users/:id/disable', { preHandler: requirePermission('user:manage') }, async (req) => {
    const id = (req.params as { id: string }).id
    if (id === req.authUser!.id) throw new HttpError(400, 'You cannot disable your own account.', 'VALIDATION')
    await app.db.collection('users').updateOne({ _id: id }, { $set: { disabled: true }, $inc: { sessionVersion: 1 } })
    await audit(req, { action: 'user:disable', resource: 'user', resourceId: id })
    return { id, disabled: true }
  })

  app.delete('/users/:id', { preHandler: requirePermission('user:manage') }, async (req) => {
    const id = (req.params as { id: string }).id
    if (id === req.authUser!.id) throw new HttpError(400, 'You cannot delete your own account.', 'VALIDATION')
    const existing = await app.db.collection('users').findOne({ _id: id })
    if (!existing) throw new HttpError(404, 'User not found.', 'NOT_FOUND')
    if (existing.role === 'SUPER_ADMIN' || existing.role === 'ADMIN') {
      throw new HttpError(403, 'Admin accounts cannot be deleted from this screen.', 'FORBIDDEN')
    }
    await app.db.collection('users').deleteOne({ _id: id })
    await audit(req, { action: 'user:delete', resource: 'user', resourceId: id, before: { email: existing.email, role: existing.role } })
    return { id, deleted: true }
  })

  app.get('/users/:id/activity', { preHandler: requirePermission('user:manage') }, async (req) => {
    const id = (req.params as { id: string }).id
    const user = await app.db.collection('users').findOne({ _id: id }, { projection: { loginHistory: 1 } })
    const logs = await app.db.collection('auditLogs').find({ actorId: id }).sort({ at: -1 }).limit(30).toArray()
    return { loginHistory: user?.loginHistory ?? [], audit: logs.map((log) => pub(log)) }
  })

  app.get('/ministries', { preHandler: requirePermission('assistant:use') }, async () => {
    const ministries = await app.db.collection('ministries').find().toArray()
    const departments = await app.db.collection('departments').find().toArray()
    const documents = await app.db.collection('documents').find().toArray()
    return {
      ministries: ministries.map((ministry) => ({
        ...pub(ministry),
        departments: departments.filter((department) => department.ministryId === ministry._id).map((department) => pub(department)),
        documents: documents.filter((document) => document.ministryId === ministry._id).length,
      })),
    }
  })

  app.get('/audit', { preHandler: requirePermission('audit:read') }, async (req) => {
    const query = req.query as { action?: string; resource?: string }
    const filter: Record<string, unknown> = {}
    if (query.action) filter.action = query.action
    if (query.resource) filter.resource = query.resource
    const rows = await app.db.collection('auditLogs').find(filter).sort({ at: -1 }).limit(100).toArray()
    return { logs: rows.map((row) => pub(row)) }
  })

  app.get('/notifications', { preHandler: app.requireUser }, async (req) => {
    const user = req.authUser!
    const isAdmin = user.role === 'SUPER_ADMIN' || user.role === 'ADMIN'
    const filter = isAdmin
      ? {
          $or: [
            { userId: user.id },
            { userId: null },
            { kind: 'tax_due' },
          ],
        }
      : {
          $or: [
            { userId: user.id },
            { userId: null, checkpointId: { $in: user.checkpointIds || [] } },
            { userId: null, kind: 'tax_due', district: { $in: user.districts?.length ? user.districts : ['__none__'] } },
          ],
        }
    const rows = await app.db.collection('notifications').find(filter).sort({ at: -1 }).limit(40).toArray()
    return { notifications: rows.map((row) => pub(row)) }
  })

  app.post('/notifications/:id/read', { preHandler: app.requireUser }, async (req) => {
    const id = (req.params as { id: string }).id
    await app.db.collection('notifications').updateOne({ _id: id }, { $set: { read: true } })
    return { id, read: true }
  })

  app.get('/reports/overview', { preHandler: requirePermission('report:read') }, async (req) => {
    const canRevenue = req.authUser!.role === 'SUPER_ADMIN' || req.authUser!.role === 'ADMIN'
    const payments = canRevenue ? await app.db.collection('taxPayments').find().toArray() : []
    const verified = payments.filter((payment) => payment.verified).reduce((sum, payment) => sum + payment.amount, 0)
    const unverified = payments.filter((payment) => !payment.verified).reduce((sum, payment) => sum + payment.amount, 0)
    return {
      vehicles: await app.db.collection('vehicles').countDocuments(),
      users: req.authUser!.role === 'PUBLIC' ? undefined : await app.db.collection('users').countDocuments(),
      camerasOnline: await app.db.collection('cameras').countDocuments({ connectionStatus: 'online' }),
      camerasOffline: await app.db.collection('cameras').countDocuments({ connectionStatus: 'offline' }),
      detections: await app.db.collection('cameraDetections').countDocuments(),
      incidents: await app.db.collection('trafficEvents').countDocuments({ status: 'open' }),
      checkpoints: await app.db.collection('checkpoints').countDocuments({ status: 'active' }),
      documents: await app.db.collection('documents').countDocuments(),
      revenue: canRevenue ? { verified, unverified, currency: 'USD' } : undefined,
      recent: (await app.db.collection('auditLogs').find().sort({ at: -1 }).limit(8).toArray()).map((row) => pub(row)),
    }
  })

  app.get('/reports/revenue', { preHandler: requirePermission('revenue:read') }, async () => {
    const payments = await app.db.collection('taxPayments').find().toArray()
    const byMonth: Record<string, { verified: number; unverified: number }> = {}
    for (const payment of payments) {
      const month = String(payment.paidAt).slice(0, 7)
      byMonth[month] ??= { verified: 0, unverified: 0 }
      byMonth[month][payment.verified ? 'verified' : 'unverified'] += payment.amount
    }
    return { currency: 'USD', byMonth, source: 'simulated' }
  })

  app.get('/system/settings', { preHandler: requirePermission('audit:read') }, async () => {
    const settings = await app.db.collection('settings').findOne({ _id: 'system' })
    return {
      aiModel: settings?.aiModel,
      retentionDays: settings?.retentionDays,
      trafficSimulator: settings?.trafficSimulator,
      notifyEmail: settings?.notifyEmail ?? '',
      openRouterConfigured: Boolean(process.env.OPENROUTER_API_KEY),
      s3Configured: Boolean(process.env.S3_ENDPOINT),
      whatsappConfigured: process.env.WHATSAPP_ENABLED === 'true',
      storage: app.runtime.storageMode,
      mongo: app.runtime.mongoMode,
      redis: app.runtime.redisMode,
      permissions: ROLE_PERMISSIONS,
    }
  })

  app.patch('/system/settings', { preHandler: requirePermission('system:manage') }, async (req) => {
    const body = parse(settingsPatchSchema, req.body)
    const before = await app.db.collection('settings').findOne({ _id: 'system' })
    await app.db.collection('settings').updateOne({ _id: 'system' }, { $set: body }, { upsert: true })
    await audit(req, { action: 'system:settings', resource: 'settings', resourceId: 'system', before: pub(before), after: body })
    return { ok: true }
  })

  app.get('/system/storage', { preHandler: requirePermission('system:manage') }, async () => app.storage.usage())

  app.post('/system/backup', { preHandler: requirePermission('system:manage') }, async (req) => {
    const dump: Record<string, unknown[]> = {}
    for (const name of BACKUP_COLLECTIONS) dump[name] = await app.db.collection(name).find().toArray()
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const file = path.join(repoRoot(), 'data', 'backups', `somgov-${stamp}.json`)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify(dump))
    await audit(req, { action: 'system:backup', resource: 'database', after: { file: path.basename(file) } })
    return { file: path.basename(file), collections: BACKUP_COLLECTIONS.length }
  })

  app.post('/system/restore', { preHandler: requirePermission('system:manage') }, async (req) => {
    const body = req.body as { snapshot?: Record<string, unknown[]> }
    if (!body.snapshot) throw new HttpError(400, 'snapshot is required', 'VALIDATION')
    for (const [name, rows] of Object.entries(body.snapshot)) {
      if (!BACKUP_COLLECTIONS.includes(name) || !Array.isArray(rows)) continue
      await app.db.collection(name).deleteMany({})
      if (rows.length) await app.db.collection(name).insertMany(rows as any[])
    }
    await audit(req, { action: 'system:restore', resource: 'database' })
    return { ok: true }
  })

  app.post('/demo/run', { preHandler: requirePermission('demo:run') }, async (req) => {
    const steps: Array<{ id: number; title: string; detail: string; data?: unknown }> = []
    const camera = await app.db.collection('cameras').findOne({ _id: 'cam-km4' })
    steps.push({ id: 1, title: 'Camera', detail: `${camera?.name} feed is ${camera?.feedType}.`, data: { feedType: camera?.feedType, source: camera?.source } })
    let source: 'simulated' | 'recorded' | 'live' = 'simulated'
    let ocrConfidence = 0.96
    let plateRaw = 'MGD-4821'
    let cvNote = 'CV service was not reachable. Ingest still ran and is labeled simulated.'
    try {
      const response = await fetch(`${process.env.CV_SERVICE_URL || 'http://localhost:8000'}/detect/sample`, { signal: AbortSignal.timeout(2000) })
      if (response.ok) {
        const json = (await response.json()) as { plate?: string; ocrConfidence?: number; source?: 'simulated' | 'recorded' | 'live'; note?: string }
        if (json.plate) {
          plateRaw = json.plate
          ocrConfidence = json.ocrConfidence ?? ocrConfidence
          source = json.source ?? 'recorded'
          cvNote = json.note ?? 'CV service read the sample frame.'
        }
      }
    } catch {
      // The ingest below stays explicit about the simulated source.
    }
    const detection = await ingestDetection(app, {
      cameraId: 'cam-km4',
      plateRaw,
      vehicleClass: 'car',
      detectionConfidence: 0.94,
      ocrConfidence,
      source,
    }, { id: req.authUser!.id, role: req.authUser!.role }, req.ip)
    steps.push({ id: 2, title: 'Plate read', detail: cvNote, data: { plate: detection.plate, ocrConfidence, source } })
    const vehicle = await app.db.collection('vehicles').findOne({ _id: detection.vehicleId })
    steps.push({ id: 3, title: 'Registry', detail: vehicle ? `Matched ${vehicle.plate.raw}.` : 'No registry record.', data: { found: Boolean(vehicle) } })
    steps.push({ id: 4, title: 'Tax and licence', detail: `Tax ${detection.taxStatus}. Licence ${detection.licenseStatus}. These stay separate.`, data: { taxStatus: detection.taxStatus, licenseStatus: detection.licenseStatus } })
    steps.push({ id: 5, title: 'Digital twin', detail: 'The detection was published for the 3D city.', data: { location: camera?.location, vehicleClass: 'car' } })
    steps.push({ id: 6, title: 'Status color', detail: 'Paid tax is green. The expired licence is yellow, not hidden by the tax color.', data: { tax: 'GREEN', license: 'YELLOW' } })
    steps.push({ id: 7, title: 'Checkpoint alert', detail: 'KM4 officers received a real-time notification. Detection does not establish a violation.', data: { checkpointId: 'cp-km4' } })
    steps.push({ id: 8, title: 'Vehicle card', detail: 'The checkpoint can open the matched vehicle.', data: { vehicleId: vehicle?._id, href: vehicle ? `/vehicles/${vehicle._id}` : null } })
    steps.push({ id: 9, title: 'Trace', detail: 'Camera-based detection history, not live GPS.', data: { href: vehicle ? `/vehicles/${vehicle._id}` : null } })
    const answer = await answerQuestion({
      db: app.db,
      user: { role: 'PUBLIC', ministryIds: [] },
      ministryId: 'min-finance',
      message: 'Waa maxay muddada canshuurta baabuurka?',
      language: 'so',
    })
    steps.push({ id: 10, title: 'Somali question', detail: 'A citizen asked the finance assistant, in Somali, through the WhatsApp pipeline.', data: { question: 'Waa maxay muddada canshuurta baabuurka?' } })
    steps.push({ id: 11, title: 'Cited answer', detail: answer.text, data: { citations: answer.citations, model: answer.model } })
    return { steps, home: homeForRole(req.authUser!.role) }
  })
}
