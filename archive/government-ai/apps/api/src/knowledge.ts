import { randomUUID } from 'node:crypto'
import type { Db } from 'mongodb'
import { loadAgentHistory, runWhatsAppAgent } from './ai/agent/whatsapp-agent'
import {
  ASSISTANT_PROMPTS,
  REFUSAL,
  cosine,
  detectLanguage,
  extractPlateMention,
  filterChunks,
  formatPlate,
  hashEmbedding,
  isSensitiveRecordRequest,
  rankChunks,
  sanitizeChunk,
  type RetrievalChunk,
  type RetrievalUser,
} from '@somgov/shared'
import { writeAudit } from './audit'
import { currentLicense, rollupTax } from './domain'
import type { EventBus } from './bus'

export interface Citation {
  documentId: string
  documentTitle: string
  section: string
  ministryId: string
}

function mapChunk(doc: Record<string, any>): RetrievalChunk {
  return {
    id: doc._id,
    documentId: doc.documentId,
    documentTitle: doc.documentTitle,
    ministryId: doc.ministryId,
    departmentId: doc.departmentId,
    access: doc.access,
    section: doc.section,
    text: doc.text,
    embedding: doc.embedding,
  }
}

export async function retrieve(
  db: Db,
  user: RetrievalUser,
  ministryId: string,
  query: string,
): Promise<RetrievalChunk[]> {
  const docs = await db.collection('documentChunks').find({ ministryId }).toArray()
  const visible = filterChunks(user, docs.map(mapChunk), ministryId)
  const ranked = rankChunks(query, visible, 4)
  if (process.env.OPENROUTER_API_KEY && visible.length) {
    const embedded = await embed(query)
    if (embedded) {
      return [...visible]
        .map((chunk) => ({ chunk, score: cosine(embedded, chunk.embedding ?? hashEmbedding(chunk.text)) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 4)
        .map((row) => row.chunk)
    }
  }
  return ranked
}

export function composeGrounded(language: 'en' | 'so', chunks: RetrievalChunk[]) {
  if (!chunks.length) return { text: REFUSAL[language], citations: [] as Citation[] }
  const top = chunks[0]
  const quote = sanitizeChunk(top.text).trim()
  const text =
    language === 'so'
      ? `Waxaan ka helay tan ilaha rasmiga ah:\n\n${quote}\n\n(${top.documentTitle} § ${top.section})`
      : `This is what the official knowledge base says:\n\n${quote}\n\n(${top.documentTitle} § ${top.section})`
  return {
    text,
    citations: chunks.slice(0, 3).map(cite),
  }
}

function cite(chunk: RetrievalChunk): Citation {
  return {
    documentId: chunk.documentId,
    documentTitle: chunk.documentTitle,
    section: chunk.section,
    ministryId: chunk.ministryId,
  }
}

async function modelName(db: Db) {
  const settings = await db.collection('settings').findOne({ _id: 'system' })
  return settings?.aiModel || process.env.OPENROUTER_MODEL || 'openai/gpt-4o-mini'
}

async function openRouter(messages: unknown[], model: string): Promise<string | null> {
  if (!process.env.OPENROUTER_API_KEY) return null
  try {
    const response = await fetch(`${process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1'}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model, temperature: 0.1, messages }),
      signal: AbortSignal.timeout(20000),
    })
    if (!response.ok) return null
    const json = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> }
    return json.choices?.[0]?.message?.content ?? null
  } catch {
    return null
  }
}

async function embed(text: string): Promise<number[] | null> {
  if (!process.env.OPENROUTER_API_KEY) return null
  try {
    const response = await fetch(`${process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1'}/embeddings`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: process.env.OPENROUTER_EMBEDDING_MODEL || 'openai/text-embedding-3-small',
        input: text,
      }),
      signal: AbortSignal.timeout(20000),
    })
    if (!response.ok) return null
    const json = (await response.json()) as { data?: Array<{ embedding?: number[] }> }
    return json.data?.[0]?.embedding ?? null
  } catch {
    return null
  }
}

export async function answerQuestion(options: {
  db: Db
  user: RetrievalUser
  ministryId: string
  message: string
  language?: 'en' | 'so' | 'ar' | 'mixed'
  history?: Array<{ role: string; text: string }>
  adminTest?: boolean
}) {
  const language = options.language ?? detectLanguage(options.message)
  if (options.user.role === 'PUBLIC' && (extractPlateMention(options.message) || /owner|milkiile|haraaga/i.test(options.message))) {
    const text =
      language === 'so'
        ? 'Boggan dadweynaha ma soo saari karo taargo, milkiile, ama canshuur gaar ah.'
        : 'This public chat cannot look up plates, owners, or personal tax records.'
    return { text, citations: [] as Citation[], language, model: 'guardrail', confidence: 1, retrievalMode: 'guard' as const }
  }

  const { getCachedAnswer, setCachedAnswer } = await import('./ai/cache/semantic')
  const cached = !options.history?.length ? await getCachedAnswer(options.ministryId, options.message) : null
  if (cached) {
    return {
      text: cached.text,
      citations: cached.citations as Citation[],
      language,
      model: `${cached.model}+cache`,
      confidence: 0.8,
      retrievalMode: 'cache' as const,
    }
  }

  const { generateGroundedAnswer } = await import('./ai/rag/generate')
  const answer = await generateGroundedAnswer({
    db: options.db,
    user: options.user,
    ministryId: options.ministryId,
    message: options.message,
    language,
    history: options.history,
    adminTest: options.adminTest,
  })

  if (answer.citations.length && answer.confidence >= 0.7) {
    await setCachedAnswer(options.ministryId, options.message, {
      text: answer.text,
      citations: answer.citations,
      model: answer.model,
    })
  }

  return answer
}

function retentionDate(days: number) {
  return new Date(Date.now() + days * 86400000)
}

export async function handleInbound(
  db: Db,
  bus: EventBus,
  input: { from: string; body: string; channel: 'whatsapp' | 'web'; ip?: string; transcript?: string },
) {
  const settings = await db.collection('settings').findOne({ _id: 'system' })
  const days = Number(settings?.retentionDays || 90)
  const body = input.transcript?.trim() || input.body
  const language = detectLanguage(body)
  let conversation: Record<string, any> | null = await db.collection('conversations').findOne({ channel: input.channel, externalId: input.from })
  if (!conversation) {
    conversation = {
      _id: randomUUID(),
      channel: input.channel,
      externalId: input.from,
      language,
      ministryId: 'min-general',
      handoffState: 'bot',
      verifiedPlates: [],
      pendingPlate: null,
      createdAt: new Date().toISOString(),
    }
    await db.collection('conversations').insertOne(conversation as any)
  }
  await db.collection('messages').insertOne({
    _id: randomUUID(),
    conversationId: conversation._id,
    role: 'user',
    text: body,
    language,
    at: new Date().toISOString(),
    expireAt: retentionDate(days),
    voice: Boolean(input.transcript),
  })

  let reply = ''
  let citations: Citation[] = []
  const plate = extractPlateMention(body)
  const offeredCode = codeBesidesPlate(body, plate ?? conversation.pendingPlate ?? null)

  const { routeIntent } = await import('./ai/intent/router')
  const { appendSessionMemory, getSessionMemory } = await import('./ai/session/memory')
  const intent = await routeIntent(body)
  const session = await getSessionMemory(String(conversation._id))

  if (/^(👍|👎|👍️|👎️)$/u.test(body.trim()) || /^(thumbs?\s*up|thumbs?\s*down)$/i.test(body.trim())) {
    const rating = /👎|down/i.test(body) ? 'down' : 'up'
    await db.collection('conversations').updateOne({ _id: conversation._id }, { $set: { rating } })
    await db.collection('chatFeedback').insertOne({
      _id: randomUUID(),
      conversationId: conversation._id,
      messageId: 'last',
      rating,
      channel: input.channel,
      ministryId: conversation.ministryId,
      createdAt: new Date(),
    })
    reply = language === 'so' ? 'Mahadsanid qiimayntaada.' : 'Thank you for your rating.'
  } else if (input.transcript === '' && !input.body) {
    reply = language === 'so'
      ? 'Fariin cod ah ayaa la helay. Qorista codka ma shaqayn. Fadlan qor fariin.'
      : 'Voice note received. Transcription is not configured. Please send text.'
  } else if (/\bofficer\b/i.test(body)) {
    // Handoff happens only when the person types "officer". The agent never hands over on its own.
    await db.collection('conversations').updateOne({ _id: conversation._id }, { $set: { handoffState: 'queued', handoffSummary: body.slice(0, 500) } })
    reply = language === 'so' ? 'Waan kuu gudbiyay sarkaal. Fadlan sug. Markaad dhamayso qiimee 👍 ama 👎.' : 'An officer has been asked to take this chat. When we finish, please rate 👍 or 👎.'
    await notifyOfficers(db, bus, 'Human handoff', `${input.from} is waiting`)
  } else if (intent.intent === 'abuse') {
    reply = language === 'so' ? 'Ma caawin karo codsiyada waxyeellada leh. Haddii aad u baahan tahay adeeg rasmi ah, qor si nabad ah.' : 'I cannot help with harmful requests. If you need an official service, please ask respectfully.'
  } else if (intent.intent === 'complaint' || /cabasho|complaint/i.test(body)) {
    const complaint = {
      _id: randomUUID(),
      ministryId: intent.ministryId || conversation.ministryId || 'min-interior',
      subject: body.slice(0, 80),
      body,
      contact: input.from,
      status: 'open',
      source: 'live',
      at: new Date().toISOString(),
    }
    await db.collection('complaints').insertOne(complaint)
    reply = language === 'so'
      ? `Cabashada waa la diiwaangeliyay. Tixraac: ${complaint._id.slice(0, 8)}. Qiimee 👍 ama 👎 haddii aad rabto.`
      : `Complaint recorded. Reference ${complaint._id.slice(0, 8)}. Rate 👍 or 👎 if you like.`
  } else if (isSensitiveRecordRequest(body) || conversation.pendingPlate) {
    const target = plate ?? conversation.pendingPlate
    const vehicle = target
      ? await db.collection('vehicles').findOne({ 'plate.normalized': target })
      : null
    const owner = vehicle ? await db.collection('vehicleOwners').findOne({ _id: vehicle.ownerId }) : null
    const verified = target && (conversation.verifiedPlates ?? []).includes(target)
    const matches = Boolean(offeredCode && owner?.verificationCode && offeredCode === owner.verificationCode)
    if (matches && target) {
      await db.collection('conversations').updateOne(
        { _id: conversation._id },
        { $set: { pendingPlate: null }, $addToSet: { verifiedPlates: target } },
      )
      reply = await registryReply(db, vehicle, language)
      await writeAudit(db, { id: input.from, role: 'whatsapp' }, { action: 'tax:read', resource: 'vehicle', resourceId: vehicle?._id, meta: { channel: 'whatsapp' } }, input.ip ?? '')
    } else if (offeredCode && !matches) {
      reply = language === 'so' ? 'Koodhka lama aqbalin. Xog lama bixin.' : 'That code does not match. No record was released.'
    } else if (!verified) {
      await db.collection('conversations').updateOne({ _id: conversation._id }, { $set: { pendingPlate: target } })
      reply = language === 'so'
        ? 'Xaqiiji aqoonsigaaga ka hor intaanan sheegin canshuur ama ruqsad. Soo dir koodhkaaga xaqiijinta.'
        : 'Identity verification is required before personal tax or vehicle records. Send your verification code.'
    } else {
      reply = await registryReply(db, vehicle, language)
      await writeAudit(db, { id: input.from, role: 'whatsapp' }, { action: 'tax:read', resource: 'vehicle', resourceId: vehicle?._id, meta: { channel: 'whatsapp' } }, input.ip ?? '')
    }
  } else {
    const ministryId = intent.ministryId || guessMinistry(body) || conversation.ministryId || 'min-general'
    await db.collection('conversations').updateOne({
      _id: conversation._id,
    }, {
      $set: {
        ministryId,
        language: intent.language || language,
        lastMessageAt: new Date(),
        updatedAt: new Date(),
      },
      $inc: { messageCount: 1 },
    })
    const agent = await runWhatsAppAgent({
      db,
      message: body,
      language: (intent.language as string) || language,
      ministryId,
      history: await loadAgentHistory(db, String(conversation._id), body),
    })
    reply = agent.text
    citations = agent.citations
  }

  const assistantId = randomUUID()
  await db.collection('messages').insertOne({
    _id: assistantId,
    conversationId: conversation._id,
    role: 'assistant',
    text: reply,
    citations,
    language,
    intent: intent.intent,
    at: new Date().toISOString(),
    expireAt: retentionDate(days),
  })
  await appendSessionMemory(
    String(conversation._id),
    [
      { role: 'user', text: body, at: new Date().toISOString() },
      { role: 'assistant', text: reply, at: new Date().toISOString() },
    ],
    intent.language || language,
  )
  return { reply, conversationId: conversation._id, citations, language, intent: intent.intent }
}

async function registryReply(db: Db, vehicle: Record<string, any> | null, language: 'en' | 'so') {
  if (!vehicle) {
    return language === 'so' ? 'Diiwaan ma jiro taargadan.' : 'No registry record for this plate.'
  }
  const tax = await rollupTax(db, vehicle._id)
  const license = await currentLicense(db, vehicle._id)
  const plate = formatPlate(vehicle.plate.raw)
  if (language === 'so') {
    return `Taargada ${plate}: canshuur ${tax.taxStatus}, ruqsad ${license.licenseStatus}. Xogtan waxay ka timid diiwaanka gaadiidka.`
  }
  return `Plate ${plate}: tax ${tax.taxStatus}, license ${license.licenseStatus}. This comes from the vehicle registry.`
}

function codeBesidesPlate(body: string, plate: string | null) {
  let text = body.toUpperCase()
  if (plate) {
    text = text.replaceAll(plate, ' ')
    text = text.replaceAll(formatPlate(plate).toUpperCase(), ' ')
  }
  return text.match(/\b(\d{4,8})\b/)?.[1]
}

function guessMinistry(text: string) {
  if (/canshuur|tax|receipt|rasiid/i.test(text)) return 'min-finance'
  if (/taraafik|license|ruqsad|checkpoint|gaadiid/i.test(text)) return 'min-transport'
  if (/caafimaad|clinic|hospital/i.test(text)) return 'min-health'
  if (/waxbarash|school/i.test(text)) return 'min-education'
  if (/ganacsi|business/i.test(text)) return 'min-commerce'
  if (/cadaalad|court|justice/i.test(text)) return 'min-justice'
  if (/cabasho|interior|degmo/i.test(text)) return 'min-interior'
  return 'min-general'
}

async function notifyOfficers(db: Db, bus: EventBus, title: string, body: string) {
  const admins = await db.collection('users').find({ role: { $in: ['ADMIN', 'SUPER_ADMIN'] }, disabled: false }).toArray()
  for (const admin of admins) {
    const note = {
      _id: randomUUID(),
      userId: admin._id,
      title,
      body,
      read: false,
      source: 'live',
      at: new Date().toISOString(),
      expireAt: new Date(Date.now() + 30 * 86400000),
    }
    await db.collection('notifications').insertOne(note)
    await bus.publish('alerts', note)
  }
}

export async function embedText(text: string) {
  const remote = await embed(text)
  if (remote) return { embedding: remote, embeddingModel: process.env.OPENROUTER_EMBEDDING_MODEL || 'openrouter' }
  return { embedding: hashEmbedding(text), embeddingModel: 'local-hash' }
}

export function splitChunks(body: string) {
  const parts = body.split(/\n(?=# )/).map((part) => part.trim()).filter(Boolean)
  return (parts.length ? parts : [body]).map((part) => ({
    section: part.split('\n')[0].replace(/^#\s*/, '').slice(0, 80) || 'Body',
    text: sanitizeChunk(part),
  }))
}

export async function extractText(filename: string, buffer: Buffer) {
  const ext = filename.toLowerCase().split('.').pop()
  if (ext === 'txt' || ext === 'md' || ext === 'csv') return { text: buffer.toString('utf8'), needsOcr: false }
  if (ext === 'docx') {
    const mammoth = await import('mammoth')
    const result = await mammoth.extractRawText({ buffer })
    return { text: result.value, needsOcr: !result.value.trim() }
  }
  if (ext === 'xlsx') {
    const XLSX = await import('xlsx')
    const book = XLSX.read(buffer)
    const text = book.SheetNames.map((name) => XLSX.utils.sheet_to_csv(book.Sheets[name])).join('\n')
    return { text, needsOcr: !text.trim() }
  }
  if (ext === 'pdf') {
    try {
      const pdfParse = (await import('pdf-parse')).default
      const result = await pdfParse(buffer)
      if (result.text?.trim()) return { text: result.text, needsOcr: false }
    } catch {
      return { text: '', needsOcr: true }
    }
    return { text: '', needsOcr: true }
  }
  return { text: '', needsOcr: true }
}
