// String `_id` documents match the rest of SOMGOV; Mongo typings expect ObjectId.
// @ts-nocheck
import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import {
  adminChatSchema,
  botSettingsSchema,
  documentsQuerySchema,
  feedbackSchema,
  knowledgeDocumentCreateSchema,
  ministryUpsertSchema,
} from '@somgov/shared'
import { audit } from '../audit'
import { requirePermission } from '../guard'
import { HttpError, parse } from '../http'
import { answerQuestion } from '../knowledge'
import { enqueueIngestion, runInlineIngest } from '../ai/workers/bootstrap'
import { appendSessionMemory, getSessionMemory } from '../ai/session/memory'

function maskPii(text: string) {
  return text
    .replace(/\+?\d{8,15}/g, '[phone]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/\b[A-Z]{1,3}[-\s]?\d{3,6}\b/g, '[plate]')
}

export async function registerAiAdmin(app: FastifyInstance) {
  app.get('/ai/documents/stats', { preHandler: requirePermission('document:read') }, async () => {
    const col = app.db.collection('documents')
    const [total, indexed, processing, failed, chunks, weekAgo] = await Promise.all([
      col.countDocuments({}),
      col.countDocuments({ status: { $in: ['INDEXED', 'ready'] } }),
      col.countDocuments({ status: { $in: ['PROCESSING', 'UPLOADED', 'processing'] } }),
      col.countDocuments({ status: 'FAILED' }),
      app.db.collection('documentChunks').countDocuments({ status: { $in: ['INDEXED', undefined as any] } }),
      app.db.collection('messages').countDocuments({
        role: 'user',
        at: { $gte: new Date(Date.now() - 7 * 86400000).toISOString() },
      }),
    ])
    const prevWeek = await app.db.collection('messages').countDocuments({
      role: 'user',
      at: {
        $gte: new Date(Date.now() - 14 * 86400000).toISOString(),
        $lt: new Date(Date.now() - 7 * 86400000).toISOString(),
      },
    })
    const changePct = prevWeek === 0 ? (weekAgo > 0 ? 100 : 0) : Math.round(((weekAgo - prevWeek) / prevWeek) * 100)
    const sparkline = []
    for (let i = 6; i >= 0; i--) {
      const start = new Date()
      start.setHours(0, 0, 0, 0)
      start.setDate(start.getDate() - i)
      const end = new Date(start)
      end.setDate(end.getDate() + 1)
      const count = await app.db.collection('messages').countDocuments({
        role: 'user',
        at: { $gte: start.toISOString(), $lt: end.toISOString() },
      })
      sparkline.push(count)
    }
    return {
      total,
      indexed,
      processing,
      failed,
      chunks,
      queriesThisWeek: weekAgo,
      changePct,
      sparkline,
    }
  })

  app.get('/ai/documents', { preHandler: requirePermission('document:read') }, async (req) => {
    const q = parse(documentsQuerySchema, req.query ?? {})
    const filter: Record<string, unknown> = {}
    if (q.ministryId) filter.ministryId = q.ministryId
    if (q.status) filter.status = q.status
    if (q.language) filter.language = q.language
    if (q.fileType) filter['file.ext'] = q.fileType
    if (req.authUser!.role !== 'SUPER_ADMIN' && req.authUser!.role !== 'ADMIN' && req.authUser!.ministryIds.length) {
      filter.ministryId = { $in: req.authUser!.ministryIds }
    }
    if (q.q) {
      filter.$or = [
        { title: { $regex: q.q, $options: 'i' } },
        { description: { $regex: q.q, $options: 'i' } },
        { categoryTags: { $regex: q.q, $options: 'i' } },
      ]
    }
    const sortField = q.sort || 'updatedAt'
    const sortDir = q.order === 'asc' ? 1 : -1
    const limit = q.limit || 25
    let cursorFilter = filter
    if (q.cursor) {
      try {
        const cur = JSON.parse(Buffer.from(q.cursor, 'base64url').toString('utf8')) as { u: string; id: string }
        cursorFilter = {
          ...filter,
          $and: [
            ...(filter.$and as unknown[] || []),
            {
              $or: [
                { [sortField]: { [sortDir === -1 ? '$lt' : '$gt']: cur.u } },
                { [sortField]: cur.u, _id: { [sortDir === -1 ? '$lt' : '$gt']: cur.id } },
              ],
            },
          ],
        }
      } catch {
        /* ignore bad cursor */
      }
    }
    const rows = await app.db
      .collection('documents')
      .find(cursorFilter)
      .sort({ [sortField]: sortDir, _id: sortDir })
      .limit(limit + 1)
      .toArray()
    const hasMore = rows.length > limit
    const page = hasMore ? rows.slice(0, limit) : rows
    const last = page[page.length - 1]
    const nextCursor =
      hasMore && last
        ? Buffer.from(JSON.stringify({ u: last[sortField] ?? last.createdAt, id: last._id }), 'utf8').toString('base64url')
        : null
    const ministries = await app.db.collection('ministries').find().toArray()
    const byId = new Map(ministries.map((m) => [m._id, m]))
    return {
      documents: page.map((row) => ({
        id: row._id,
        title: row.title,
        ministryId: row.ministryId,
        ministryName: byId.get(row.ministryId)?.name,
        language: row.language || 'mixed',
        fileType: row.file?.ext || (row.r2Key ? String(row.r2Key).split('.').pop() : 'text'),
        pages: row.pages ?? null,
        chunks: row.chunkCount ?? 0,
        status: row.status,
        uploadedBy: row.uploadedBy || row.createdBy,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt || row.createdAt,
        processing: row.processing,
        source: row.source,
      })),
      nextCursor,
    }
  })

  app.post('/ai/documents', { preHandler: requirePermission('document:write') }, async (req) => {
    const fields: Record<string, string> = {}
    let file: { filename: string; mimetype: string; buffer: Buffer } | null = null
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        if (part.file) {
          const buffer = await part.toBuffer()
          if (buffer.length > 50 * 1024 * 1024) throw new HttpError(400, 'File exceeds 50MB', 'FILE_TOO_LARGE')
          file = { filename: part.filename, mimetype: part.mimetype, buffer }
        }
      } else fields[part.fieldname] = String(part.value)
    }
    let tags: string[] = []
    try {
      tags = fields.categoryTags ? JSON.parse(fields.categoryTags) : fields.category ? [fields.category] : []
    } catch {
      tags = fields.category ? [fields.category] : []
    }
    const meta = parse(knowledgeDocumentCreateSchema, {
      title: fields.title,
      ministryId: fields.ministryId,
      departmentId: fields.departmentId || undefined,
      language: fields.language || 'mixed',
      categoryTags: tags,
      category: fields.category || tags[0] || 'guidance',
      description: fields.description,
      access: fields.access || 'internal',
      source: fields.source || 'recorded',
    })
    const id = randomUUID()
    const ext = file ? (file.filename.split('.').pop() || 'bin').toLowerCase() : 'txt'
    let key: string | null = null
    if (file) {
      key = `documents/${id}/${file.filename}`
      await app.storage.put(key, file.buffer, file.mimetype)
    }
    const document = {
      _id: id,
      title: meta.title,
      ministryId: meta.ministryId,
      departmentId: meta.departmentId,
      language: meta.language,
      categoryTags: meta.categoryTags,
      category: meta.category || 'guidance',
      description: meta.description,
      access: meta.access,
      status: 'UPLOADED',
      version: 1,
      chunkCount: 0,
      file: file
        ? {
            key,
            originalName: file.filename,
            contentType: file.mimetype,
            byteSize: file.buffer.length,
            ext,
          }
        : null,
      bodyText: !file && fields.text ? fields.text : null,
      r2Key: key,
      uploadedBy: req.authUser!.id,
      createdBy: req.authUser!.id,
      processing: { progressPct: 0, message: 'Queued' },
      createdAt: new Date(),
      updatedAt: new Date(),
      source: meta.source,
    }
    await app.db.collection('documents').insertOne(document)
    const queued = await enqueueIngestion({ documentId: id, version: 1 })
    if (!queued.queued) {
      await runInlineIngest(app.db, app.storage, { documentId: id, version: 1 })
    } else {
      await app.db.collection('documents').updateOne(
        { _id: id },
        { $set: { status: 'PROCESSING', 'processing.jobId': queued.jobId, updatedAt: new Date() } },
      )
    }
    await audit(req, { action: 'document:upload', resource: 'document', resourceId: id, after: { queued: queued.queued } })
    return { id, status: 'PROCESSING', jobId: queued.jobId ?? null }
  })

  app.post('/ai/documents/:id/reindex', { preHandler: requirePermission('document:write') }, async (req) => {
    const id = (req.params as { id: string }).id
    const doc = await app.db.collection('documents').findOne({ _id: id })
    if (!doc) throw new HttpError(404, 'Document not found', 'NOT_FOUND')
    const version = (doc.version || 1) + 1
    await app.db.collection('documents').updateOne(
      { _id: id },
      { $set: { version, status: 'PROCESSING', 'processing.progressPct': 0, 'processing.message': 'Re-index queued', updatedAt: new Date() } },
    )
    const queued = await enqueueIngestion({ documentId: id, version })
    if (!queued.queued) await runInlineIngest(app.db, app.storage, { documentId: id, version })
    await audit(req, { action: 'document:reindex', resource: 'document', resourceId: id })
    return { id, version, jobId: queued.jobId ?? null }
  })

  app.delete('/ai/documents/:id', { preHandler: requirePermission('document:write') }, async (req) => {
    const id = (req.params as { id: string }).id
    const doc = await app.db.collection('documents').findOne({ _id: id })
    if (!doc) throw new HttpError(404, 'Document not found', 'NOT_FOUND')
    if (doc.file?.key) await app.storage.delete?.(doc.file.key)
    await app.db.collection('documentChunks').deleteMany({ documentId: id })
    await app.db.collection('documents').deleteOne({ _id: id })
    await audit(req, { action: 'document:delete', resource: 'document', resourceId: id })
    return { id, deleted: true }
  })

  app.get('/ai/documents/:id/events', { preHandler: requirePermission('document:read') }, async (req, reply) => {
    const id = (req.params as { id: string }).id
    reply.hijack()
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': process.env.WEB_ORIGIN || '*',
    })
    let closed = false
    req.raw.on('close', () => {
      closed = true
    })
    for (let i = 0; i < 60 && !closed; i++) {
      const doc = await app.db.collection('documents').findOne({ _id: id })
      if (!doc) break
      reply.raw.write(`data: ${JSON.stringify({ status: doc.status, processing: doc.processing, chunkCount: doc.chunkCount })}\n\n`)
      if (doc.status === 'INDEXED' || doc.status === 'FAILED') break
      await new Promise((r) => setTimeout(r, 2000))
    }
    reply.raw.end()
  })

  app.get('/ai/ministries/stats', { preHandler: requirePermission('assistant:use') }, async () => {
    const ministries = await app.db.collection('ministries').find().toArray()
    const active = ministries.filter((m) => (m.status || 'active') === 'active').length
    const docs = await app.db.collection('documents').countDocuments({})
    const chats = await app.db.collection('conversations').countDocuments({})
    const up = await app.db.collection('chatFeedback').countDocuments({ rating: 'up' })
    const down = await app.db.collection('chatFeedback').countDocuments({ rating: 'down' })
    const satisfaction = up + down === 0 ? null : Math.round((up / (up + down)) * 100)
    return { total: ministries.length, active, documents: docs, chats, satisfaction }
  })

  app.get('/ai/ministries', { preHandler: requirePermission('assistant:use') }, async (req) => {
    const q = (req.query as { q?: string; status?: string }).q
    const status = (req.query as { status?: string }).status
    const filter: Record<string, unknown> = {}
    if (status && status !== 'all') filter.status = status
    if (q) filter.$or = [{ name: { $regex: q, $options: 'i' } }, { nameSo: { $regex: q, $options: 'i' } }, { slug: { $regex: q, $options: 'i' } }]
    const ministries = await app.db.collection('ministries').find(filter).sort({ name: 1 }).toArray()
    const ids = ministries.map((m) => m._id)
    const [docGroups, chunkGroups, chatGroups, feedback] = await Promise.all([
      app.db.collection('documents').aggregate([{ $match: { ministryId: { $in: ids } } }, { $group: { _id: '$ministryId', n: { $sum: 1 } } }]).toArray(),
      app.db
        .collection('documentChunks')
        .aggregate([
          { $match: { ministryId: { $in: ids }, $or: [{ status: 'INDEXED' }, { status: { $exists: false } }] } },
          { $group: { _id: '$ministryId', n: { $sum: 1 } } },
        ])
        .toArray(),
      app.db.collection('conversations').aggregate([{ $match: { ministryId: { $in: ids } } }, { $group: { _id: '$ministryId', n: { $sum: 1 } } }]).toArray(),
      app.db
        .collection('chatFeedback')
        .aggregate([
          { $match: { ministryId: { $in: ids }, rating: { $in: ['up', 'down'] } } },
          { $group: { _id: { ministryId: '$ministryId', rating: '$rating' }, n: { $sum: 1 } } },
        ])
        .toArray(),
    ])
    const docsMap = Object.fromEntries(docGroups.map((g) => [g._id, g.n]))
    const chunksMap = Object.fromEntries(chunkGroups.map((g) => [g._id, g.n]))
    const chatsMap = Object.fromEntries(chatGroups.map((g) => [g._id, g.n]))
    const feedbackMap: Record<string, { up: number; down: number }> = {}
    for (const row of feedback) {
      const mid = String((row._id as { ministryId: string }).ministryId)
      const rating = (row._id as { rating: string }).rating
      feedbackMap[mid] ??= { up: 0, down: 0 }
      if (rating === 'up') feedbackMap[mid].up = row.n as number
      if (rating === 'down') feedbackMap[mid].down = row.n as number
    }
    const enriched = ministries.map((m) => {
      const fb = feedbackMap[String(m._id)] || { up: 0, down: 0 }
      const satisfaction = fb.up + fb.down === 0 ? null : Math.round((fb.up / (fb.up + fb.down)) * 100)
      return {
        id: m._id,
        name: m.name,
        nameSo: m.nameSo,
        slug: m.slug,
        status: m.status || 'active',
        documentCount: docsMap[m._id as string] || 0,
        chunkCount: chunksMap[m._id as string] || 0,
        queryCount: chatsMap[m._id as string] || 0,
        satisfaction,
        logoKey: m.logoKey,
      }
    })
    return { ministries: enriched }
  })

  app.post('/ai/ministries', { preHandler: requirePermission('ministry:manage') }, async (req) => {
    const body = parse(ministryUpsertSchema, req.body)
    const id = `min-${body.slug}`
    if (await app.db.collection('ministries').findOne({ _id: id })) throw new HttpError(409, 'Ministry exists', 'CONFLICT')
    await app.db.collection('ministries').insertOne({
      _id: id,
      ...body,
      stats: { documentCount: 0, chunkCount: 0, queryCount: 0, satisfactionPct: null },
      createdAt: new Date(),
      updatedAt: new Date(),
      source: 'live',
    })
    await audit(req, { action: 'ministry:create', resource: 'ministry', resourceId: id })
    return { id }
  })

  app.patch('/ai/ministries/:id', { preHandler: requirePermission('ministry:manage') }, async (req) => {
    const id = (req.params as { id: string }).id
    const body = parse(ministryUpsertSchema.partial(), req.body)
    await app.db.collection('ministries').updateOne({ _id: id }, { $set: { ...body, updatedAt: new Date() } })
    return { id }
  })

  app.post('/ai/ministries/:id/chat', { preHandler: requirePermission('assistant:use') }, async (req) => {
    const ministryId = (req.params as { id: string }).id
    const body = parse(adminChatSchema, { ...(req.body as object), ministryId })
    let conversationId = body.conversationId
    if (!conversationId) {
      const existing = await app.db.collection('conversations').findOne(
        { ministryId, channel: 'admin', createdByUserId: req.authUser!.id },
        { sort: { lastMessageAt: -1, updatedAt: -1, createdAt: -1 } },
      )
      conversationId = existing ? String(existing._id) : randomUUID()
      if (!existing) {
        await app.db.collection('conversations').insertOne({
          _id: conversationId,
          channel: 'admin',
          ministryId,
          ministryScope: 'single',
          language: body.language,
          handoffState: 'none',
          messageCount: 0,
          lastMessageAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
          createdByUserId: req.authUser!.id,
        })
      }
    }
    const history = (await getSessionMemory(conversationId)).turns
    const answer = await answerQuestion({
      db: app.db,
      user: { role: req.authUser!.role, ministryIds: req.authUser!.ministryIds },
      ministryId,
      message: body.message,
      language: body.language,
      history,
      adminTest: true,
    })
    const expireAt = new Date(Date.now() + 90 * 86400000)
    const userMsgId = randomUUID()
    const asstMsgId = randomUUID()
    await app.db.collection('messages').insertMany([
      { _id: userMsgId, conversationId, role: 'user', text: body.message, at: new Date(), expireAt },
      {
        _id: asstMsgId,
        conversationId,
        role: 'assistant',
        text: answer.text,
        citations: answer.citations,
        model: answer.model,
        at: new Date(),
        expireAt,
      },
    ])
    await appendSessionMemory(
      conversationId,
      [
        { role: 'user', text: body.message, at: new Date().toISOString() },
        { role: 'assistant', text: answer.text, at: new Date().toISOString() },
      ],
      answer.language,
    )
    await app.db.collection('conversations').updateOne(
      { _id: conversationId },
      { $set: { lastMessageAt: new Date(), updatedAt: new Date() }, $inc: { messageCount: 2 } },
    )
    return { ...answer, conversationId, messageId: asstMsgId }
  })

  app.post('/ai/feedback', { preHandler: requirePermission('assistant:use') }, async (req) => {
    const body = parse(feedbackSchema, req.body)
    await app.db.collection('chatFeedback').updateOne(
      { messageId: body.messageId },
      {
        $set: {
          conversationId: body.conversationId,
          messageId: body.messageId,
          rating: body.rating,
          reason: body.reason,
          channel: 'admin',
          createdAt: new Date(),
        },
      },
      { upsert: true },
    )
    return { ok: true }
  })

  app.get('/ai/overview', { preHandler: requirePermission('report:read') }, async () => {
    const days = []
    for (let i = 13; i >= 0; i--) {
      const start = new Date()
      start.setHours(0, 0, 0, 0)
      start.setDate(start.getDate() - i)
      const end = new Date(start)
      end.setDate(end.getDate() + 1)
      const queries = await app.db.collection('messages').countDocuments({
        role: 'user',
        at: { $gte: start.toISOString(), $lt: end.toISOString() },
      })
      days.push({ day: start.toISOString().slice(0, 10), queries })
    }
    const unanswered = await app.db.collection('messages').countDocuments({
      role: 'assistant',
      citations: { $size: 0 },
    })
    const up = await app.db.collection('chatFeedback').countDocuments({ rating: 'up' })
    const down = await app.db.collection('chatFeedback').countDocuments({ rating: 'down' })
    return {
      queriesPerDay: days,
      unanswered,
      satisfaction: up + down === 0 ? null : Math.round((up / (up + down)) * 100),
      thumbsUp: up,
      thumbsDown: down,
      languages: { so: 0, en: 0, ar: 0, mixed: 0 },
      topQuestions: [],
    }
  })

  app.get('/ai/conversations', { preHandler: requirePermission('assistant:use') }, async (req) => {
    const q = req.query as { channel?: string; ministryId?: string; mine?: string }
    const filter: Record<string, unknown> = {}
    if (q.channel) filter.channel = q.channel
    if (q.ministryId) filter.ministryId = q.ministryId
    if (q.mine === '1' || q.mine === 'true') filter.createdByUserId = req.authUser!.id
    const rows = await app.db.collection('conversations').find(filter).sort({ lastMessageAt: -1, createdAt: -1 }).limit(100).toArray()
    return {
      conversations: rows.map((row) => ({
        id: row._id,
        channel: row.channel,
        ministryId: row.ministryId,
        language: row.language,
        handoffState: row.handoffState,
        rating: row.rating,
        createdAt: row.createdAt,
        lastMessageAt: row.lastMessageAt,
        externalUserKey: row.externalId ? '[masked]' : null,
      })),
    }
  })

  app.get('/ai/ministries/:id/chat', { preHandler: requirePermission('assistant:use') }, async (req) => {
    const ministryId = (req.params as { id: string }).id
    const conversation = await app.db.collection('conversations').findOne(
      { ministryId, channel: 'admin', createdByUserId: req.authUser!.id },
      { sort: { lastMessageAt: -1, updatedAt: -1, createdAt: -1 } },
    )
    if (!conversation) return { conversationId: null, messages: [] }
    const messages = await app.db.collection('messages').find({ conversationId: conversation._id }).sort({ at: 1 }).toArray()
    return {
      conversationId: conversation._id,
      messages: messages.map((m) => ({
        id: m._id,
        role: m.role,
        text: maskPii(m.textRedacted || m.text || ''),
        citations: m.citations ?? [],
        messageId: m._id,
        at: m.at,
      })),
    }
  })

  app.get('/ai/conversations/:id', { preHandler: requirePermission('assistant:use') }, async (req) => {
    const id = (req.params as { id: string }).id
    const messages = await app.db.collection('messages').find({ conversationId: id }).sort({ at: 1 }).toArray()
    return {
      messages: messages.map((m) => ({
        id: m._id,
        role: m.role,
        text: maskPii(m.textRedacted || m.text || ''),
        citations: m.citations ?? [],
        at: m.at,
      })),
    }
  })

  app.get('/ai/settings/bot', { preHandler: requirePermission('system:manage') }, async () => {
    const settings = await app.db.collection('botSettings').findOne({ _id: 'default' })
    return { settings }
  })

  app.patch('/ai/settings/bot', { preHandler: requirePermission('system:manage') }, async (req) => {
    const body = parse(botSettingsSchema, req.body)
    await app.db.collection('botSettings').updateOne(
      { _id: 'default' },
      { $set: { ...body, updatedAt: new Date(), updatedBy: req.authUser!.id } },
      { upsert: true },
    )
    await audit(req, { action: 'botSettings:update', resource: 'botSettings', resourceId: 'default' })
    return { ok: true }
  })
}
