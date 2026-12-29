import { randomUUID } from 'node:crypto'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import type { FastifyInstance } from 'fastify'
import {
  TRACE_DISCLAIMER,
  assessmentSchema,
  formatPlate,
  inspectionSchema,
  licenseSchema,
  normalizePlate,
  paymentSchema,
  reasonSchema,
  vehicleCreateSchema,
  vehiclePatchSchema,
} from '@somgov/shared'
import { audit } from '../audit'
import { isDemoMode } from '../test-env'
import { assertTaxOverrideAllowed } from '../tax-protect'
import { invalidateLiveRegistryCache, presentVehicle } from '../domain'
import { assertScope, requirePermission } from '../guard'
import { HttpError, parse, pub } from '../http'

export async function registerRecords(app: FastifyInstance) {
  const read = { preHandler: requirePermission('vehicle:read') }
  const write = { preHandler: requirePermission('vehicle:write') }

  app.get('/vehicles', read, async (req) => {
    const query = req.query as { plate?: string; district?: string; category?: string }
    const filter: Record<string, unknown> = {}
    if (query.plate) {
      filter['plate.normalized'] = normalizePlate(query.plate)
    }
    if (query.district) filter.district = query.district
    if (query.category) filter.category = query.category
    if (req.authUser!.role === 'TRAFFIC_USER' && req.authUser!.districts.length) {
      filter.district = { $in: req.authUser!.districts }
    }
    const vehicles = await app.db.collection('vehicles').find(filter).limit(1000).toArray()
    return { vehicles: await Promise.all(vehicles.map((vehicle) => presentVehicle(app.db, vehicle, req.authUser!))) }
  })

  app.get('/vehicles/lookup', read, async (req) => {
    const plate = String((req.query as { plate?: string }).plate ?? '').trim()
    if (!plate) throw new HttpError(400, 'Plate is required', 'VALIDATION')
    const vehicle = await app.db.collection('vehicles').findOne({ 'plate.normalized': normalizePlate(plate) })
    await audit(req, { action: 'vehicle:lookup', resource: 'vehicle', resourceId: vehicle?._id ?? null, meta: { plate: normalizePlate(plate) } })
    if (!vehicle) return { found: false, registry: 'missing', plate: formatPlate(plate), vehicle: null }
    return { found: true, registry: 'matched', plate: formatPlate(plate), vehicle: await presentVehicle(app.db, vehicle, req.authUser!) }
  })

  app.get('/vehicles/:id', read, async (req) => {
    const vehicle = await mustVehicle(app, (req.params as { id: string }).id)
    if (req.authUser!.role === 'TRAFFIC_USER') assertScope(req.authUser!, { district: vehicle.district })
    return presentVehicle(app.db, vehicle, req.authUser!)
  })

  app.get('/vehicles/:id/photo', read, async (req, reply) => {
    const vehicle = await mustVehicle(app, (req.params as { id: string }).id)
    if (req.authUser!.role === 'TRAFFIC_USER') assertScope(req.authUser!, { district: vehicle.district })
    if (!vehicle.imageKey) throw new HttpError(404, 'No photo', 'NOT_FOUND')
    const buffer = await app.storage.get(vehicle.imageKey)
    return reply
      .header('Cache-Control', 'private, max-age=300')
      .type(vehicle.imageContentType || 'image/jpeg')
      .send(buffer)
  })

  app.get('/vehicles/:id/owner-avatar', read, async (req, reply) => {
    const vehicle = await mustVehicle(app, (req.params as { id: string }).id)
    if (req.authUser!.role === 'TRAFFIC_USER') assertScope(req.authUser!, { district: vehicle.district })
    const owner = vehicle.ownerId ? await app.db.collection('vehicleOwners').findOne({ _id: vehicle.ownerId }) : null
    if (!owner?.avatarKey) throw new HttpError(404, 'No avatar', 'NOT_FOUND')
    const buffer = await app.storage.get(owner.avatarKey)
    return reply
      .header('Cache-Control', 'private, max-age=300')
      .type(owner.avatarContentType || 'image/png')
      .send(buffer)
  })

  app.post('/vehicles/:id/owner-avatar', write, async (req) => {
    const vehicle = await mustVehicle(app, (req.params as { id: string }).id)
    if (req.authUser!.role === 'TRAFFIC_USER') assertScope(req.authUser!, { district: vehicle.district })
    if (!vehicle.ownerId) throw new HttpError(400, 'Vehicle has no owner', 'VALIDATION')
    let image: { mimetype: string; buffer: Buffer } | null = null
    for await (const part of req.parts()) {
      if (part.type === 'file' && part.fieldname === 'image') {
        const buffer = await part.toBuffer()
        if (buffer.length) image = { mimetype: part.mimetype || 'image/png', buffer }
      }
    }
    if (!image) throw new HttpError(400, 'Upload an image file', 'VALIDATION')
    if (!image.mimetype.startsWith('image/')) throw new HttpError(400, 'Upload an image file', 'VALIDATION')
    const avatarKey = `owners/${String(vehicle.ownerId)}/avatar`
    await app.storage.put(avatarKey, image.buffer, image.mimetype)
    await app.db.collection('vehicleOwners').updateOne(
      { _id: vehicle.ownerId },
      { $set: { avatarKey, avatarContentType: image.mimetype } },
    )
    return { ok: true, avatarKey }
  })

  app.post('/vehicles', write, async (req) => {
    const contentType = String(req.headers['content-type'] ?? '')
    let payload: unknown = req.body
    let image: { filename: string; mimetype: string; buffer: Buffer } | null = null

    if (contentType.includes('multipart/form-data')) {
      const fields: Record<string, string> = {}
      try {
        for await (const part of req.parts()) {
          if (part.type === 'file' && part.fieldname === 'image') {
            const buffer = await part.toBuffer()
            if (buffer.length) {
              image = {
                filename: part.filename || 'vehicle.jpg',
                mimetype: part.mimetype || 'image/jpeg',
                buffer,
              }
            }
          } else if (part.type === 'field') {
            fields[part.fieldname] = String(part.value ?? '')
          }
        }
      } catch (error) {
        throw new HttpError(400, error instanceof Error ? error.message : 'Invalid upload', 'VALIDATION')
      }

      const ownerRaw = fields.owner
      let owner: { name?: string; phone?: string; district?: string } = {
        name: fields.ownerName || fields.name,
        phone: fields.phone || undefined,
        district: fields.district,
      }
      if (ownerRaw) {
        try {
          const parsedOwner = JSON.parse(ownerRaw) as { name?: string; phone?: string; district?: string }
          owner = {
            name: parsedOwner.name || owner.name,
            phone: parsedOwner.phone || owner.phone,
            district: parsedOwner.district || owner.district,
          }
        } catch {
          /* keep flat fields */
        }
      }

      payload = {
        plate: fields.plate,
        category: fields.category,
        district: fields.district,
        source: fields.source || 'simulated',
        owner,
      }
    }

    const body = parse(vehicleCreateSchema, payload)
    const normalized = normalizePlate(body.plate)
    if (!normalized) throw new HttpError(400, 'Plate is required', 'VALIDATION')
    if (await app.db.collection('vehicles').findOne({ 'plate.normalized': normalized })) {
      throw new HttpError(409, 'That plate is already registered.', 'DUPLICATE')
    }
    if (image && !image.mimetype.startsWith('image/')) {
      throw new HttpError(400, 'Upload an image file', 'VALIDATION')
    }

    const ownerId = randomUUID()
    const vehicleId = randomUUID()
    const stamped = new Date().toISOString()
    let imageKey: string | null = null
    let imageContentType: string | null = null
    if (image) {
      const safeName = image.filename.replace(/[^a-zA-Z0-9._-]/g, '_') || 'vehicle.jpg'
      imageKey = `vehicles/${vehicleId}/${safeName}`
      imageContentType = image.mimetype
      await app.storage.put(imageKey, image.buffer, image.mimetype)
    }

    await app.db.collection('vehicleOwners').insertOne({
      _id: ownerId,
      ...body.owner,
      verificationCode: String(Math.floor(100000 + Math.random() * 900000)),
      source: body.source,
      createdAt: stamped,
    })
    await app.db.collection('vehicles').insertOne({
      _id: vehicleId,
      plate: { raw: formatPlate(body.plate), normalized },
      category: body.category,
      color: body.color ?? null,
      district: body.district,
      ownerId,
      status: 'active',
      recordStatus: 'recorded',
      investigation: null,
      imageKey,
      imageContentType,
      registrationHistory: [{ at: stamped, action: 'registered', by: req.authUser!.id, reason: 'Created in SOMGOV' }],
      source: body.source,
      createdAt: stamped,
      updatedAt: stamped,
    })
    invalidateLiveRegistryCache([normalized])
    await audit(req, { action: 'vehicle:create', resource: 'vehicle', resourceId: vehicleId })
    const vehicle = await mustVehicle(app, vehicleId)
    return presentVehicle(app.db, vehicle, req.authUser!)
  })

  app.patch('/vehicles/:id', write, async (req) => {
    const id = (req.params as { id: string }).id
    const before = await mustVehicle(app, id)
    if (req.authUser!.role === 'TRAFFIC_USER') assertScope(req.authUser!, { district: before.district })

    const contentType = String(req.headers['content-type'] ?? '')
    let payload: unknown = req.body
    let image: { filename: string; mimetype: string; buffer: Buffer } | null = null

    if (contentType.includes('multipart/form-data')) {
      const fields: Record<string, string> = {}
      try {
        for await (const part of req.parts()) {
          if (part.type === 'file' && part.fieldname === 'image') {
            const buffer = await part.toBuffer()
            if (buffer.length) {
              image = {
                filename: part.filename || 'vehicle.jpg',
                mimetype: part.mimetype || 'image/jpeg',
                buffer,
              }
            }
          } else if (part.type === 'field') {
            fields[part.fieldname] = String(part.value ?? '')
          }
        }
      } catch (error) {
        throw new HttpError(400, error instanceof Error ? error.message : 'Invalid upload', 'VALIDATION')
      }

      const ownerRaw = fields.owner
      let owner: { name?: string; phone?: string; district?: string; nationalIdLast4?: string } | undefined
      if (ownerRaw) {
        try {
          owner = JSON.parse(ownerRaw) as typeof owner
        } catch {
          owner = {
            name: fields.ownerName || fields.name || undefined,
            phone: fields.phone || undefined,
            district: fields.district || undefined,
          }
        }
      } else if (fields.ownerName || fields.phone) {
        owner = {
          name: fields.ownerName || undefined,
          phone: fields.phone || undefined,
          district: fields.district || undefined,
        }
      }

      payload = {
        plate: fields.plate || undefined,
        category: fields.category || undefined,
        district: fields.district || undefined,
        taxStatus: fields.taxStatus || undefined,
        owner,
      }
    }

    const body = parse(vehiclePatchSchema, payload)
    // Refuse BEFORE any write: a forced tax status would delete and recreate assessments and payments.
    if (body.taxStatus) {
      assertTaxOverrideAllowed({ demoMode: isDemoMode(), role: req.authUser!.role, vehicleSource: before.source })
    }
    if (image && !image.mimetype.startsWith('image/')) {
      throw new HttpError(400, 'Upload an image file', 'VALIDATION')
    }

    const stamped = new Date().toISOString()
    const $set: Record<string, unknown> = { updatedAt: stamped }

    if (body.category) $set.category = body.category
    if (body.color !== undefined) $set.color = body.color
    if (body.district) $set.district = body.district
    if (body.ownerId) $set.ownerId = body.ownerId
    if (body.plate) {
      const normalized = normalizePlate(body.plate)
      if (!normalized) throw new HttpError(400, 'Plate is required', 'VALIDATION')
      const clash = await app.db.collection('vehicles').findOne({
        'plate.normalized': normalized,
        _id: { $ne: id },
      })
      if (clash) throw new HttpError(409, 'That plate is already registered.', 'DUPLICATE')
      $set.plate = { raw: formatPlate(body.plate), normalized }
    }

    if (image) {
      const safeName = image.filename.replace(/[^a-zA-Z0-9._-]/g, '_') || 'vehicle.jpg'
      const imageKey = `vehicles/${id}/${Date.now()}-${safeName}`
      await app.storage.put(imageKey, image.buffer, image.mimetype)
      $set.imageKey = imageKey
      $set.imageContentType = image.mimetype
    }

    await app.db.collection('vehicles').updateOne({ _id: id }, { $set })

    if (body.owner && before.ownerId) {
      const ownerSet: Record<string, unknown> = {}
      if (body.owner.name !== undefined) ownerSet.name = body.owner.name
      if (body.owner.phone !== undefined) ownerSet.phone = body.owner.phone
      if (body.owner.district !== undefined) ownerSet.district = body.owner.district
      if (body.owner.nationalIdLast4 !== undefined) ownerSet.nationalIdLast4 = body.owner.nationalIdLast4
      if (Object.keys(ownerSet).length) {
        await app.db.collection('vehicleOwners').updateOne({ _id: before.ownerId }, { $set: ownerSet })
      }
    }

    if (body.taxStatus) {
      // Demo-only override (guarded above). Keep a snapshot of what is replaced so the change is reviewable.
      const replaced = {
        assessments: await app.db.collection('taxAssessments').find({ vehicleId: id }).toArray(),
        payments: await app.db.collection('taxPayments').find({ vehicleId: id }).toArray(),
      }
      await audit(req, { action: 'tax:demo-override', resource: 'vehicle', resourceId: id, before: replaced, after: { taxStatus: body.taxStatus } })
      await setVehicleTaxStatus(app, id, body.taxStatus)
    }

    invalidateLiveRegistryCache([
      String(before.plate?.normalized || before.plate?.raw || ''),
      body.plate ? normalizePlate(body.plate) : '',
    ])

    await audit(req, {
      action: 'vehicle:update',
      resource: 'vehicle',
      resourceId: id,
      before: pub(before),
      after: { ...body, imageUpdated: Boolean(image) },
    })
    return presentVehicle(app.db, await mustVehicle(app, id), req.authUser!)
  })

  app.post('/vehicles/:id/activate', write, async (req) => statusChange(app, req, 'active'))
  app.post('/vehicles/:id/suspend', write, async (req) => statusChange(app, req, 'suspended'))

  app.post('/vehicles/:id/flag', { preHandler: requirePermission('review:write') }, async (req) => {
    const id = (req.params as { id: string }).id
    const body = parse(reasonSchema, req.body)
    const investigation = { reason: body.reason, at: new Date().toISOString(), by: req.authUser!.id, establishesViolation: false }
    await app.db.collection('vehicles').updateOne({ _id: id }, { $set: { investigation, recordStatus: 'flagged' } })
    await audit(req, { action: 'vehicle:flag', resource: 'vehicle', resourceId: id, after: investigation })
    return { ok: true, investigation }
  })

  app.post('/vehicles/:id/validate', write, async (req) => {
    const id = (req.params as { id: string }).id
    await app.db.collection('vehicles').updateOne({ _id: id }, { $set: { recordStatus: 'validated', updatedAt: new Date().toISOString() } })
    await audit(req, { action: 'vehicle:validate', resource: 'vehicle', resourceId: id })
    return { ok: true, recordStatus: 'validated' }
  })

  app.post('/vehicles/:id/review', { preHandler: requirePermission('review:write') }, async (req) => {
    const id = (req.params as { id: string }).id
    const body = parse(reasonSchema, req.body)
    await app.db.collection('vehicles').updateOne({ _id: id }, { $set: { recordStatus: 'pending_review' } })
    await audit(req, { action: 'vehicle:submit-review', resource: 'vehicle', resourceId: id, after: body })
    return { ok: true, recordStatus: 'pending_review' }
  })

  app.get('/vehicles/:id/trace', { preHandler: requirePermission('detection:read') }, async (req) => {
    const vehicle = await mustVehicle(app, (req.params as { id: string }).id)
    const filter: Record<string, unknown> = { 'plate.normalized': vehicle.plate.normalized }
    if (req.authUser!.role === 'CHECKPOINT_USER') filter.checkpointId = { $in: req.authUser!.checkpointIds }
    if (req.authUser!.role === 'TRAFFIC_USER' && req.authUser!.districts.length) filter.district = { $in: req.authUser!.districts }
    const history = await app.db.collection('cameraDetections').find(filter).sort({ timestamp: 1 }).toArray()
    const cameraIds = [...new Set(history.map((item) => item.cameraId))]
    const cameras = await app.db.collection('cameras').find({ _id: { $in: cameraIds } }).toArray()
    await audit(req, { action: 'vehicle:trace', resource: 'vehicle', resourceId: vehicle._id })
    return {
      disclaimer: TRACE_DISCLAIMER,
      notGps: true,
      vehicleId: vehicle._id,
      plate: vehicle.plate,
      latest: history.at(-1) ? pub(history.at(-1)!) : null,
      history: history.map((item) => pub(item)),
      route: history.map((item) => ({
        detectionId: item._id,
        cameraId: item.cameraId,
        cameraName: cameras.find((camera) => camera._id === item.cameraId)?.name ?? item.cameraId,
        timestamp: item.timestamp,
        coordinates: cameras.find((camera) => camera._id === item.cameraId)?.location?.coordinates ?? null,
        source: item.source,
      })),
    }
  })

  app.post('/licenses', { preHandler: requirePermission('license:write') }, async (req) => {
    const body = parse(licenseSchema, req.body)
    await mustVehicle(app, body.vehicleId)
    const id = randomUUID()
    await app.db.collection('vehicleLicenses').insertOne({ _id: id, ...body })
    await audit(req, { action: 'license:write', resource: 'license', resourceId: id })
    return { id, ...body }
  })

  app.patch('/licenses/:id', { preHandler: requirePermission('license:write') }, async (req) => {
    const id = (req.params as { id: string }).id
    const current = await app.db.collection('vehicleLicenses').findOne({ _id: id })
    if (!current) throw new HttpError(404, 'License not found', 'NOT_FOUND')
    const body = parse(licenseSchema.partial(), req.body)
    await app.db.collection('vehicleLicenses').updateOne({ _id: id }, { $set: body })
    await audit(req, { action: 'license:update', resource: 'license', resourceId: id, before: pub(current), after: body })
    return pub(await app.db.collection('vehicleLicenses').findOne({ _id: id }))
  })

  app.get('/tax/assessments', { preHandler: requirePermission('tax:read') }, async (req) => {
    const vehicleId = (req.query as { vehicleId?: string }).vehicleId
    const rows = await app.db.collection('taxAssessments').find(vehicleId ? { vehicleId } : {}).limit(200).toArray()
    return { assessments: rows.map((row) => pub(row)) }
  })

  app.post('/tax/assessments', { preHandler: requirePermission('tax:write') }, async (req) => {
    const body = parse(assessmentSchema, req.body)
    const vehicle = await mustVehicle(app, body.vehicleId)
    const duplicate = await app.db.collection('taxAssessments').findOne({ vehicleId: body.vehicleId, period: body.period })
    if (duplicate) throw new HttpError(409, `This vehicle already has an assessment for ${body.period}`, 'DUPLICATE_ASSESSMENT')
    const id = randomUUID()
    await app.db.collection('taxAssessments').insertOne({ _id: id, ...body, createdAt: new Date().toISOString() })
    await audit(req, { action: 'tax:assess', resource: 'assessment', resourceId: id, after: body })
    invalidateLiveRegistryCache([String(vehicle.plate?.normalized || vehicle.plate?.raw || '')])
    return { id, ...body }
  })

  app.get('/tax/payments', { preHandler: requirePermission('tax:read') }, async (req) => {
    const vehicleId = (req.query as { vehicleId?: string }).vehicleId
    const rows = await app.db.collection('taxPayments').find(vehicleId ? { vehicleId } : {}).sort({ paidAt: -1 }).limit(200).toArray()
    return { payments: rows.map((row) => pub(row)) }
  })

  app.post('/tax/payments', { preHandler: requirePermission('tax:write') }, async (req) => {
    const body = parse(paymentSchema, req.body)
    // The cashier confirms the money was received: the payment is recorded and verified in one step.
    const confirmReceived = (req.body as { confirmReceived?: unknown } | undefined)?.confirmReceived === true
    return withPaymentLock(body.assessmentId, async () => {
    const assessment = await app.db.collection('taxAssessments').findOne({ _id: body.assessmentId })
    if (!assessment) throw new HttpError(404, 'Assessment not found', 'NOT_FOUND')
    // Guard against double clicks, repeated references and paying more than is assessed.
    const existing = await app.db.collection('taxPayments').find({ assessmentId: body.assessmentId }).toArray()
    if (body.reference && existing.some((row) => row.reference && row.reference === body.reference)) {
      throw new HttpError(409, 'A payment with this reference is already recorded', 'DUPLICATE_PAYMENT')
    }
    const recent = Date.now() - 15_000
    if (existing.some((row) => row.amount === body.amount && row.method === body.method && new Date(row.paidAt).getTime() > recent)) {
      throw new HttpError(409, 'An identical payment was just recorded. Wait before repeating it.', 'DUPLICATE_PAYMENT')
    }
    const recorded = existing.reduce((sum, row) => sum + Number(row.amount || 0), 0)
    if (recorded + body.amount > Number(assessment.amount) + 0.0001) {
      throw new HttpError(409, `Payment exceeds the remaining balance (${Math.max(0, Number(assessment.amount) - recorded)})`, 'OVERPAYMENT')
    }
    const id = randomUUID()
    const stamped = new Date().toISOString()
    const payment = { _id: id, ...body, vehicleId: assessment.vehicleId, verified: confirmReceived, ...(confirmReceived ? { verifiedBy: req.authUser!.id, verifiedAt: stamped } : {}), paidAt: stamped }
    await app.db.collection('taxPayments').insertOne(payment)
    await audit(req, { action: 'tax:pay', resource: 'payment', resourceId: id, after: pub(payment) })
    if (confirmReceived) await audit(req, { action: 'tax:verify', resource: 'payment', resourceId: id, before: { verified: false }, after: { verified: true, receivedConfirmed: true } })
    const payer = await app.db.collection('vehicles').findOne({ _id: assessment.vehicleId })
    invalidateLiveRegistryCache([String(payer?.plate?.normalized || payer?.plate?.raw || '')])
    return pub(payment)
    })
  })

  app.post('/tax/payments/:id/verify', { preHandler: requirePermission('tax:write') }, async (req) => {
    const id = (req.params as { id: string }).id
    const payment = await app.db.collection('taxPayments').findOne({ _id: id })
    if (!payment) throw new HttpError(404, 'Payment not found', 'NOT_FOUND')
    if (payment.verified) throw new HttpError(409, 'Payment is already verified', 'ALREADY_VERIFIED')
    await app.db.collection('taxPayments').updateOne({ _id: id }, { $set: { verified: true, verifiedBy: req.authUser!.id, verifiedAt: new Date().toISOString() } })
    await audit(req, { action: 'tax:verify', resource: 'payment', resourceId: id, before: { verified: payment.verified }, after: { verified: true } })
    const payer = await app.db.collection('vehicles').findOne({ _id: payment.vehicleId })
    invalidateLiveRegistryCache([String(payer?.plate?.normalized || payer?.plate?.raw || '')])
    return { id, verified: true }
  })

  app.get('/tax/payments/:id/receipt', { preHandler: requirePermission('tax:read') }, async (req, reply) => {
    const id = (req.params as { id: string }).id
    const payment = await app.db.collection('taxPayments').findOne({ _id: id })
    if (!payment) throw new HttpError(404, 'Payment not found', 'NOT_FOUND')
    const vehicle = await mustVehicle(app, payment.vehicleId)
    const pdf = await receiptPdf(payment, vehicle)
    await audit(req, { action: 'tax:receipt', resource: 'payment', resourceId: id })
    return reply.type('application/pdf').send(pdf)
  })

  app.get('/tax/outstanding', { preHandler: requirePermission('tax:read') }, async () => {
    const assessments = await app.db.collection('taxAssessments').find().toArray()
    const payments = await app.db.collection('taxPayments').find().toArray()
    const outstanding = assessments
      .map((assessment) => {
        const mine = payments.filter((payment) => payment.assessmentId === assessment._id)
        const recorded = mine.reduce((sum, payment) => sum + payment.amount, 0)
        // Only verified payments reduce the balance; recorded-but-unverified money is reported separately.
        const paid = mine.filter((payment) => payment.verified).reduce((sum, payment) => sum + payment.amount, 0)
        return { ...pub(assessment), amountPaid: paid, verifiedAmount: paid, pendingVerificationAmount: Math.max(0, recorded - paid), balance: Math.max(0, assessment.amount - paid) }
      })
      .filter((row) => row.balance > 0.001)
    return { outstanding }
  })

  app.get('/inspections', { preHandler: requirePermission('vehicle:read') }, async (req) => {
    const filter: Record<string, unknown> = {}
    if (req.authUser!.role === 'CHECKPOINT_USER') filter.checkpointId = { $in: req.authUser!.checkpointIds }
    const rows = await app.db.collection('inspections').find(filter).sort({ at: -1 }).limit(100).toArray()
    return { inspections: rows.map((row) => pub(row)) }
  })

  app.post('/inspections', { preHandler: requirePermission('inspection:write') }, async (req) => {
    const body = parse(inspectionSchema, req.body)
    assertScope(req.authUser!, { checkpointId: body.checkpointId })
    const id = randomUUID()
    const inspection = { _id: id, ...body, by: req.authUser!.id, at: new Date().toISOString(), source: 'live' }
    await app.db.collection('inspections').insertOne(inspection)
    await app.db.collection<{ _id: string; inspectionRefs: string[] }>('vehicles').updateOne({ _id: body.vehicleId }, { $push: { inspectionRefs: id } })
    await audit(req, { action: 'inspection:create', resource: 'inspection', resourceId: id })
    return pub(inspection)
  })
}

/** One payment per assessment at a time, so two concurrent requests cannot both pass the balance check. */
const paymentLocks = new Map<string, Promise<unknown>>()
async function withPaymentLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = paymentLocks.get(key) ?? Promise.resolve()
  const run = previous.catch(() => undefined).then(fn)
  const tail = run.catch(() => undefined)
  paymentLocks.set(key, tail)
  try {
    return await run
  } finally {
    if (paymentLocks.get(key) === tail) paymentLocks.delete(key)
  }
}

async function mustVehicle(app: FastifyInstance, id: string) {
  const vehicle = await app.db.collection('vehicles').findOne({ _id: id })
  if (!vehicle) throw new HttpError(404, 'Vehicle not found', 'NOT_FOUND')
  return vehicle
}

/** Rebuild assessments/payments so derived tax status matches GREEN / RED / GRAY. */
async function setVehicleTaxStatus(app: FastifyInstance, vehicleId: string, taxStatus: 'GREEN' | 'RED' | 'GRAY') {
  await app.db.collection('taxPayments').deleteMany({ vehicleId })
  await app.db.collection('taxAssessments').deleteMany({ vehicleId })
  const vehicle = await app.db.collection('vehicles').findOne({ _id: vehicleId })
  invalidateLiveRegistryCache([String(vehicle?.plate?.normalized || vehicle?.plate?.raw || '')])
  if (taxStatus === 'GRAY') return

  const assessmentId = randomUUID()
  const amount = 100
  const stamped = new Date().toISOString()
  const dueAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
  await app.db.collection('taxAssessments').insertOne({
    _id: assessmentId,
    vehicleId,
    amount,
    dueAt,
    period: String(new Date().getFullYear()),
    source: 'simulated',
    createdAt: stamped,
  })

  if (taxStatus === 'GREEN') {
    await app.db.collection('taxPayments').insertOne({
      _id: randomUUID(),
      assessmentId,
      vehicleId,
      amount,
      method: 'mobile',
      reference: 'EDIT-TAX',
      verified: true,
      verifiedAt: stamped,
      paidAt: stamped,
      source: 'simulated',
    })
  }
}

async function statusChange(app: FastifyInstance, req: any, status: 'active' | 'suspended') {
  const id = req.params.id as string
  const body = parse(reasonSchema, req.body)
  const before = await mustVehicle(app, id)
  const entry = { at: new Date().toISOString(), action: status === 'active' ? 'activated' : 'suspended', by: req.authUser.id, reason: body.reason }
  await app.db.collection<{ _id: string; registrationHistory: unknown[] }>('vehicles').updateOne(
    { _id: id },
    { $set: { status, updatedAt: entry.at }, $push: { registrationHistory: entry } },
  )
  await audit(req, { action: `vehicle:${status}`, resource: 'vehicle', resourceId: id, before: { status: before.status }, after: { status, reason: body.reason } })
  return presentVehicle(app.db, await mustVehicle(app, id), req.authUser)
}

async function receiptPdf(payment: Record<string, any>, vehicle: Record<string, any>) {
  const pdf = await PDFDocument.create()
  const page = pdf.addPage([420, 560])
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const write = (text: string, y: number, size = 12) => page.drawText(text, { x: 40, y, size, font, color: rgb(0.08, 0.14, 0.12) })
  write('SOMGOV SAMPLE RECEIPT', 510, 18)
  write(payment.source === 'simulated' ? 'SIMULATED / DEMO — not a treasury original' : payment.source.toUpperCase(), 486, 10)
  write(`Plate ${vehicle.plate.raw}`, 450)
  write(`Amount ${payment.amount}`, 426)
  write(`Method ${payment.method}`, 402)
  write(`Reference ${payment.reference || '—'}`, 378)
  write(`Verified ${payment.verified ? 'yes' : 'no'}`, 354)
  write(`Paid ${payment.paidAt}`, 330)
  write('Tax status and licence status are separate records.', 280, 10)
  return Buffer.from(await pdf.save())
}
