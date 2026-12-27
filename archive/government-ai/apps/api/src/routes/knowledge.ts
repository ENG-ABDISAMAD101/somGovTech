import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import {
  MINISTRIES,
  chatSchema,
  complaintSchema,
  documentMetaSchema,
  nearbySchema,
  routeSchema,
  whatsappInboundSchema,
} from '@somgov/shared'
import { audit } from '../audit'
import { requirePermission } from '../guard'
import { HttpError, parse, repoRoot } from '../http'
import { answerQuestion, embedText, extractText, handleInbound, splitChunks } from '../knowledge'
import { findRoute } from '../mobility'
import { connectWhatsApp, disconnectWhatsApp, whatsappState } from '../whatsapp'
import { sendUltramsgChat, taxDueMessage, ultramsgConfigured } from '../ultramsg'

export async function registerKnowledge(app: FastifyInstance) {
  app.get('/documents', { preHandler: requirePermission('document:read') }, async (req) => {
    const query = req.query as { q?: string; ministryId?: string }
    const filter: Record<string, unknown> = {}
    if (query.ministryId) filter.ministryId = query.ministryId
    if (req.authUser!.role !== 'SUPER_ADMIN' && req.authUser!.role !== 'ADMIN' && req.authUser!.ministryIds.length) {
      filter.ministryId = { $in: req.authUser!.ministryIds }
    }
    let rows = await app.db.collection('documents').find(filter).sort({ createdAt: -1 }).limit(100).toArray()
    if (query.q) {
      const needle = query.q.toLowerCase()
      rows = rows.filter((row) => `${row.title} ${row.description ?? ''}`.toLowerCase().includes(needle))
    }
    return {
      documents: rows.map((row) => ({
        id: row._id,
        title: row.title,
        ministryId: row.ministryId,
        departmentId: row.departmentId,
        category: row.category,
        description: row.description,
        access: row.access,
        status: row.status,
        processingStatus: row.processingStatus,
        version: row.version,
        source: row.source,
        createdAt: row.createdAt,
      })),
    }
  })

  app.get('/documents/:id', { preHandler: requirePermission('document:read') }, async (req) => {
    const id = (req.params as { id: string }).id
    const document = await app.db.collection('documents').findOne({ _id: id })
    if (!document) throw new HttpError(404, 'Document not found', 'NOT_FOUND')
    const chunks = await app.db.collection('documentChunks').find({ documentId: id }).toArray()
    return {
      document: { ...document, id: document._id, body: undefined, _id: undefined },
      chunks: chunks.map((chunk) => ({ id: chunk._id, section: chunk.section, text: chunk.text, access: chunk.access, page: chunk.page })),
    }
  })

  app.post('/documents', { preHandler: requirePermission('document:write') }, async (req) => {
    const fields: Record<string, string> = {}
    let file: { filename: string; mimetype: string; buffer: Buffer } | null = null
    for await (const part of req.parts()) {
      if (part.type === 'file') file = { filename: part.filename, mimetype: part.mimetype, buffer: await part.toBuffer() }
      else fields[part.fieldname] = String(part.value)
    }
    const meta = parse(documentMetaSchema, {
      title: fields.title,
      ministryId: fields.ministryId,
      departmentId: fields.departmentId || undefined,
      category: fields.category,
      description: fields.description,
      access: fields.access || 'internal',
      source: fields.source || 'recorded',
    })
    const id = randomUUID()
    let text = ''
    let needsOcr = false
    let r2Key: string | null = null
    if (file) {
      r2Key = `documents/${id}/${file.filename}`
      await app.storage.put(r2Key, file.buffer, file.mimetype)
      const extracted = await extractText(file.filename, file.buffer)
      text = extracted.text
      needsOcr = extracted.needsOcr
    } else if (fields.text) {
      text = fields.text
    }
    const processingStatus = needsOcr ? 'needs_ocr' : text.trim() ? 'ready' : 'failed'
    const document = {
      _id: id,
      ...meta,
      status: processingStatus === 'ready' ? 'ready' : 'processing',
      processingStatus,
      version: 1,
      r2Key,
      createdAt: new Date().toISOString(),
      createdBy: req.authUser!.id,
    }
    await app.db.collection('documents').insertOne(document)
    if (text.trim()) {
      const pieces = splitChunks(text)
      for (const [index, piece] of pieces.entries()) {
        const embedded = await embedText(piece.text)
        await app.db.collection('documentChunks').insertOne({
          _id: randomUUID(),
          documentId: id,
          documentTitle: meta.title,
          ministryId: meta.ministryId,
          departmentId: meta.departmentId,
          access: meta.access,
          section: piece.section,
          page: index + 1,
          text: piece.text,
          ...embedded,
          source: meta.source,
        })
      }
    }
    await audit(req, { action: 'document:upload', resource: 'document', resourceId: id, after: { processingStatus, needsOcr } })
    return { id, processingStatus, needsOcr, source: meta.source }
  })

  app.post('/documents/:id/archive', { preHandler: requirePermission('document:write') }, async (req) => {
    const id = (req.params as { id: string }).id
    await app.db.collection('documents').updateOne({ _id: id }, { $set: { status: 'archived' } })
    await audit(req, { action: 'document:archive', resource: 'document', resourceId: id })
    return { id, status: 'archived' }
  })

  app.post('/documents/:id/extraction-review', { preHandler: requirePermission('document:write') }, async (req) => {
    const id = (req.params as { id: string }).id
    await app.db.collection('documents').updateOne({ _id: id }, { $set: { processingStatus: 'reviewed', status: 'ready' } })
    await audit(req, { action: 'document:review-extraction', resource: 'document', resourceId: id })
    return { id, processingStatus: 'reviewed' }
  })

  app.post('/assistant/chat', { preHandler: requirePermission('assistant:use') }, async (req) => {
    const body = parse(chatSchema, req.body)
    const answer = await answerQuestion({
      db: app.db,
      user: { role: req.authUser!.role, ministryIds: req.authUser!.ministryIds },
      ministryId: body.ministryId,
      message: body.message,
      language: body.language,
    })
    const conversationId = body.conversationId ?? randomUUID()
    if (!body.conversationId) {
      await app.db.collection('conversations').insertOne({
        _id: conversationId,
        channel: 'web',
        externalId: req.authUser!.id,
        language: answer.language,
        ministryId: body.ministryId,
        handoffState: 'bot',
        verifiedPlates: [],
        createdAt: new Date().toISOString(),
      })
    }
    const days = 90
    const expireAt = new Date(Date.now() + days * 86400000)
    await app.db.collection('messages').insertMany([
      { _id: randomUUID(), conversationId, role: 'user', text: body.message, at: new Date().toISOString(), expireAt },
      { _id: randomUUID(), conversationId, role: 'assistant', text: answer.text, citations: answer.citations, at: new Date().toISOString(), expireAt },
    ])
    if (answer.citations.length === 0) {
      await audit(req, { action: 'assistant:refusal', resource: 'conversation', resourceId: conversationId })
    }
    return { ...answer, conversationId }
  })

  app.get('/assistant/conversations', { preHandler: requirePermission('assistant:use') }, async (req) => {
    const filter = req.authUser!.role === 'SUPER_ADMIN' || req.authUser!.role === 'ADMIN' ? {} : { externalId: req.authUser!.id }
    const rows = await app.db.collection('conversations').find(filter).sort({ createdAt: -1 }).limit(50).toArray()
    return { conversations: rows.map((row) => ({ id: row._id, channel: row.channel, language: row.language, ministryId: row.ministryId, handoffState: row.handoffState, createdAt: row.createdAt })) }
  })

  app.get('/assistant/conversations/:id', { preHandler: requirePermission('assistant:use') }, async (req) => {
    const id = (req.params as { id: string }).id
    const messages = await app.db.collection('messages').find({ conversationId: id }).sort({ at: 1 }).toArray()
    return { messages: messages.map((message) => ({ id: message._id, role: message.role, text: message.text, citations: message.citations ?? [], at: message.at })) }
  })

  app.post('/assistant/conversations/:id/handoff', { preHandler: requirePermission('assistant:use') }, async (req) => {
    const id = (req.params as { id: string }).id
    await app.db.collection('conversations').updateOne({ _id: id }, { $set: { handoffState: 'queued' } })
    await audit(req, { action: 'assistant:handoff', resource: 'conversation', resourceId: id })
    return { id, handoffState: 'queued' }
  })

  app.post('/assistant/complaints', { preHandler: requirePermission('assistant:use') }, async (req) => {
    const body = parse(complaintSchema, req.body)
    const id = randomUUID()
    await app.db.collection('complaints').insertOne({ _id: id, ...body, status: 'open', by: req.authUser!.id, source: 'live', at: new Date().toISOString() })
    await audit(req, { action: 'complaint:create', resource: 'complaint', resourceId: id })
    return { id, status: 'open' }
  })

  app.get('/assistant/complaints', { preHandler: requirePermission('review:write') }, async () => {
    const rows = await app.db.collection('complaints').find().sort({ at: -1 }).limit(100).toArray()
    return { complaints: rows.map((row) => ({ id: row._id, ministryId: row.ministryId, subject: row.subject, body: row.body, status: row.status, at: row.at, source: row.source })) }
  })

  app.get('/assistant/ministries', async () => ({ ministries: MINISTRIES }))

  app.get('/whatsapp/status', { preHandler: requirePermission('assistant:use') }, async () => ({
    ...whatsappState(),
    ultramsg: {
      configured: ultramsgConfigured(),
      taxAlerts: process.env.ULTRAMSG_TAX_ALERTS !== 'false',
      instanceId: process.env.ULTRAMSG_INSTANCE_ID || null,
    },
  }))

  /** Manual test: send tax-due Somali template via UltraMsg (admin). */
  app.post('/whatsapp/tax-alert/test', { preHandler: requirePermission('demo:run') }, async (req) => {
    const body = (req.body || {}) as { to?: string; plate?: string }
    const plate = String(body.plate || 'BN-2290').toUpperCase()
    const to = String(body.to || '').trim()
    if (!to) throw new HttpError(400, 'Provide owner WhatsApp number as to=+252…', 'VALIDATION')
    const text = taxDueMessage({ plate })
    const result = await sendUltramsgChat(to, text)
    if (!result.ok) throw new HttpError(502, result.error || 'UltraMsg send failed', 'ULTRAMSG_FAILED')
    return {
      ok: true,
      plate,
      to,
      body: text,
      establishesViolation: false,
      notice: 'Tax reminder only — not a violation.',
      provider: 'ultramsg',
      id: result.id,
    }
  })

  app.post('/whatsapp/connect', { preHandler: requirePermission('assistant:use') }, async (req) => {
    const force = Boolean((req.body as { force?: boolean } | null)?.force)
    return connectWhatsApp(app.bus, path.join(repoRoot(), 'data', 'whatsapp-session'), { force })
  })

  app.post('/whatsapp/disconnect', { preHandler: requirePermission('assistant:use') }, async () => disconnectWhatsApp())

  app.post('/whatsapp/inbound', { preHandler: requirePermission('demo:run') }, async (req) => {
    const body = parse(whatsappInboundSchema, req.body)
    const result = await handleInbound(app.db, app.bus, { from: body.from, body: body.body, channel: 'whatsapp', ip: req.ip, transcript: body.transcript })
    return { ...result, transport: 'demo-inbound', adapter: 'whatsapp-web.js pipeline' }
  })

  app.get('/webhooks/whatsapp', async (req, reply) => {
    const query = req.query as Record<string, string>
    if (!process.env.WHATSAPP_VERIFY_TOKEN) return reply.code(503).send({ error: { code: 'NOT_CONFIGURED', message: 'Cloud API verify token is not set. Use whatsapp-web.js for the demo.' } })
    if (query['hub.mode'] === 'subscribe' && query['hub.verify_token'] === process.env.WHATSAPP_VERIFY_TOKEN) return reply.send(query['hub.challenge'])
    return reply.code(403).send({ error: { code: 'FORBIDDEN', message: 'Verify token rejected' } })
  })

  app.post('/webhooks/whatsapp', async (req, reply) => {
    const secret = process.env.WHATSAPP_APP_SECRET
    if (!secret) return reply.code(503).send({ error: { code: 'NOT_CONFIGURED', message: 'Cloud API secret is not set.' } })
    const raw = (req as { rawBody?: string }).rawBody ?? JSON.stringify(req.body)
    const expected = createHmac('sha256', secret).update(raw).digest('hex')
    const header = String(req.headers['x-hub-signature-256'] ?? '').replace('sha256=', '')
    const a = Buffer.from(expected)
    const b = Buffer.from(header)
    if (a.length !== b.length || !timingSafeEqual(a, b)) return reply.code(401).send({ error: { code: 'UNAUTHORIZED', message: 'Bad signature' } })
    const messages = (req.body as any)?.entry?.flatMap((entry: any) => entry.changes?.flatMap((change: any) => change.value?.messages ?? []) ?? []) ?? []
    const { enqueueWhatsApp } = await import('../ai/workers/queues')
    for (const message of messages) {
      const body = message.text?.body ?? ''
      const queued = await enqueueWhatsApp({
        providerMessageId: message.id,
        from: message.from,
        body,
        ip: req.ip,
      })
      // If Redis/BullMQ unavailable, process inline; worker handles Cloud replies separately in prod
      if (!queued.queued) {
        const result = await handleInbound(app.db, app.bus, { from: message.from, body, channel: 'whatsapp', ip: req.ip })
        if (process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID && result.reply) {
          await fetch(`https://graph.facebook.com/v20.0/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ messaging_product: 'whatsapp', to: message.from, type: 'text', text: { body: result.reply } }),
          })
        }
      }
    }
    return { ok: true }
  })

  app.get('/public/traffic', async () => {
    const segments = await app.db.collection('roadSegments').find().toArray()
    const incidents = await app.db.collection('trafficEvents').find({ status: 'open' }).toArray()
    const payload = []
    for (const segment of segments) {
      const latest = await app.db.collection('trafficObservations').find({ segmentId: segment._id }).sort({ timestamp: -1 }).limit(1).next()
      payload.push({
        id: segment._id,
        name: segment.name,
        district: segment.district,
        geometry: segment.geometry,
        congestion: latest?.congestion ?? 'GRAY',
        score: latest?.score ?? null,
        source: latest?.source ?? segment.source,
      })
    }
    return {
      segments: payload,
      alerts: incidents.map((incident) => ({
        id: incident._id,
        type: incident.type,
        district: incident.district,
        note: incident.note,
        validation: incident.validation,
        source: incident.source,
        coordinates: incident.location?.coordinates ?? null,
      })),
      privateData: false,
    }
  })

  app.get('/public/alerts', async () => {
    const incidents = await app.db.collection('trafficEvents').find({ status: 'open' }).toArray()
    return {
      alerts: incidents.map((incident) => ({
        id: incident._id,
        type: incident.type,
        district: incident.district,
        note: incident.note,
        validation: 'subject to validation',
        source: incident.source,
        coordinates: incident.location?.coordinates ?? null,
      })),
    }
  })

  app.post('/public/nearby', async (req) => {
    const body = parse(nearbySchema, req.body)
    const segments = await app.db.collection('roadSegments').find().toArray()
    const nearby = []
    for (const segment of segments) {
      const coords = segment.geometry.coordinates as number[][]
      const mid = coords[Math.floor(coords.length / 2)]
      const distance = Math.hypot(mid[0] - body.longitude, mid[1] - body.latitude)
      if (distance > 0.08) continue
      const latest = await app.db.collection('trafficObservations').find({ segmentId: segment._id }).sort({ timestamp: -1 }).limit(1).next()
      nearby.push({ id: segment._id, name: segment.name, district: segment.district, congestion: latest?.congestion ?? 'GRAY', source: latest?.source ?? 'simulated' })
    }
    return { nearby, privateData: false }
  })

  app.post('/public/route', async (req) => findRoute(app.db, parse(routeSchema, req.body).origin, parse(routeSchema, req.body).destination))

  app.post('/public/chat', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const body = parse(chatSchema, req.body)
    const answer = await answerQuestion({
      db: app.db,
      user: { role: 'PUBLIC', ministryIds: [] },
      ministryId: body.ministryId,
      message: body.message,
      language: body.language,
    })
    return { ...answer, audience: 'public' }
  })

  app.get('/public/info', async () => ({
    city: 'Mogadishu',
    tagline: 'One Government. One Intelligent Platform.',
    ministries: MINISTRIES.map((ministry) => ({ id: ministry.id, name: ministry.name, nameSo: ministry.nameSo })),
    notice: 'Public pages show aggregated traffic and public documents only.',
  }))
}
