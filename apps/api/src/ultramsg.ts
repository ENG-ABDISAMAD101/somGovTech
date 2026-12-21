import { randomUUID } from 'node:crypto'
import type { Db } from 'mongodb'
import type { EventBus } from './bus'
import { writeAudit } from './audit'

/** UltraMsg WhatsApp — live CCTV tax-due (RED) only. Never simulated/demo. Never a violation. */

const lastSent = new Map<string, number>()

export function ultramsgConfigured() {
  return Boolean(process.env.ULTRAMSG_INSTANCE_ID && process.env.ULTRAMSG_TOKEN)
}

function cooldownMs() {
  const minutes = Number(process.env.ULTRAMSG_TAX_ALERT_COOLDOWN_MINUTES || 60)
  return Math.max(5, minutes) * 60_000
}

/** True when a live tax alert for this plate was sent recently (skip re-ingest spam). */
export function taxAlertOnCooldown(plateNormalized: string) {
  const key = String(plateNormalized || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
  if (!key) return false
  const prev = lastSent.get(key) || 0
  return Date.now() - prev < cooldownMs()
}

function normalizePhone(raw: string) {
  const digits = String(raw || '').replace(/[^\d+]/g, '')
  if (digits.startsWith('+')) return digits
  if (digits.startsWith('00')) return `+${digits.slice(2)}`
  return digits ? `+${digits}` : ''
}

export function taxDueMessage(info: {
  plate: string
  category?: string
  color?: string
  ownerName?: string
  cameraName?: string
}) {
  const plate = String(info.plate || '').trim().toUpperCase()
  const bits = [
    `Fadlan muwaadin, waxaa ka dhacay canshuurta gaariga ${plate}.`,
    info.category ? `Nooca: ${info.category}.` : '',
    info.color ? `Midabka: ${info.color}.` : '',
    info.cameraName ? `Kamera: ${info.cameraName}.` : '',
    'Fadlan ku bixi si degdeg ah.',
  ]
  return bits.filter(Boolean).join(' ')
}

export async function sendUltramsgChat(to: string, body: string) {
  const instance = process.env.ULTRAMSG_INSTANCE_ID
  const token = process.env.ULTRAMSG_TOKEN
  if (!instance || !token) {
    return { ok: false as const, error: 'UltraMsg not configured' }
  }
  const phone = normalizePhone(to)
  if (!phone) return { ok: false as const, error: 'Missing phone' }

  const form = new URLSearchParams()
  form.set('token', token)
  form.set('to', phone)
  form.set('body', body)

  const response = await fetch(`https://api.ultramsg.com/${instance}/messages/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    signal: AbortSignal.timeout(20_000),
  })
  const text = await response.text()
  let json: { sent?: string | boolean; message?: string; id?: string } = {}
  try {
    json = JSON.parse(text) as typeof json
  } catch {
    // non-json
  }
  if (!response.ok) {
    return { ok: false as const, error: json.message || text.slice(0, 200) || `HTTP ${response.status}` }
  }
  return { ok: true as const, id: json.id || null, raw: json }
}

async function publishCheckpointTaxAlert(
  db: Db,
  bus: EventBus | null,
  input: {
    detectionId: string
    vehicleId: string
    plateRaw: string
    plateNormalized: string
    cameraId: string
    cameraName: string
    checkpointId: string | null
    district: string | null
    category: string
    color: string | null
    ownerName: string | null
    ownerPhone: string | null
    source: string
  },
) {
  const title = `TAX DUE · ${input.plateRaw}`
  const body = [
    `Plate ${input.plateRaw}`,
    input.color ? `color ${input.color}` : null,
    `class ${input.category}`,
    `camera ${input.cameraName}`,
    input.ownerName ? `owner ${input.ownerName}` : null,
    'Tax RED — reminder only, not a violation.',
  ]
    .filter(Boolean)
    .join(' · ')

  const note = {
    _id: randomUUID(),
    userId: null,
    checkpointId: input.checkpointId,
    district: input.district,
    title,
    body,
    kind: 'tax_due',
    severity: 'high',
    plate: input.plateRaw,
    plateNormalized: input.plateNormalized,
    vehicleId: input.vehicleId,
    cameraId: input.cameraId,
    color: input.color,
    category: input.category,
    ownerName: input.ownerName,
    taxStatus: 'RED',
    detectionId: input.detectionId,
    establishesViolation: false,
    read: false,
    source: input.source,
    at: new Date().toISOString(),
    expireAt: new Date(Date.now() + 7 * 86400000),
  }
  await db.collection('notifications').insertOne(note)
  if (bus) {
    await bus.publish('alerts', note)
    await bus.publish('tax-alerts', note)
  }
  return note
}

/** Live camera + Traffic (/traffic recorded scenes). Demo/simulated never alerts. */
const ALERT_SOURCES = new Set(['live', 'recorded'])

/**
 * Tax RED → WhatsApp owner + checkpoint alert (plate, color, class, camera).
 * Never a violation. Licence unused. Simulated / MetaDrive demo never trigger this.
 */
export async function maybeAlertTaxDueWhatsApp(
  db: Db,
  input: {
    plateRaw: string
    plateNormalized: string
    taxStatus: string | null
    vehicleId: string | null
    detectionId: string
    cameraId: string
    source: string
    bus?: EventBus | null
  },
) {
  if (process.env.ULTRAMSG_TAX_ALERTS === 'false') return { skipped: 'disabled' as const }
  if (!ALERT_SOURCES.has(input.source)) return { skipped: 'not_ops_feed' as const }
  if (input.taxStatus !== 'RED') return { skipped: 'not_due' as const }
  if (!input.vehicleId) return { skipped: 'no_vehicle' as const }

  const now = Date.now()
  const prev = lastSent.get(input.plateNormalized) || 0
  if (now - prev < cooldownMs()) return { skipped: 'cooldown' as const }

  const camera = await db.collection('cameras').findOne({ _id: input.cameraId })
  const vehicle = await db.collection('vehicles').findOne({ _id: input.vehicleId })
  if (!vehicle?.ownerId) return { skipped: 'no_owner' as const }
  const owner = await db.collection('vehicleOwners').findOne({ _id: vehicle.ownerId })
  const phone = normalizePhone(String(owner?.phone || ''))
  const color = vehicle.color ? String(vehicle.color) : null
  const category = String(vehicle.category || 'vehicle')
  const ownerName = owner?.name ? String(owner.name) : null
  const cameraName = camera?.name ? String(camera.name) : String(input.cameraId)

  const body = taxDueMessage({
    plate: input.plateRaw,
    category,
    color: color || undefined,
    ownerName: ownerName || undefined,
    cameraName,
  })

  // Mark cooldown immediately so live OCR frames do not re-queue while we send.
  lastSent.set(input.plateNormalized, now)

  // Checkpoint first (fast) — plate / color / class — then WhatsApp owner.
  const checkpointNote = await publishCheckpointTaxAlert(db, input.bus || null, {
    detectionId: input.detectionId,
    vehicleId: String(input.vehicleId),
    plateRaw: input.plateRaw,
    plateNormalized: input.plateNormalized,
    cameraId: input.cameraId,
    cameraName,
    checkpointId: camera?.checkpointId ? String(camera.checkpointId) : null,
    district: camera?.district ? String(camera.district) : vehicle.district ? String(vehicle.district) : null,
    category,
    color,
    ownerName,
    ownerPhone: phone || null,
    source: input.source,
  })

  let whatsapp: { ok: boolean; id?: string | null; error?: string; phone?: string } = {
    ok: false,
    error: 'no_phone',
  }
  if (ultramsgConfigured() && phone) {
    try {
      const result = await sendUltramsgChat(phone, body)
      whatsapp = result.ok
        ? { ok: true, id: result.id, phone }
        : { ok: false, error: result.error, phone }
    } catch (err) {
      whatsapp = {
        ok: false,
        error: err instanceof Error ? err.message : 'ultramsg_error',
        phone,
      }
    }
  } else if (!ultramsgConfigured()) {
    whatsapp = { ok: false, error: 'not_configured' }
  }

  await db.collection('whatsappTaxAlerts').insertOne({
    _id: `wta-${input.detectionId}`,
    detectionId: input.detectionId,
    vehicleId: input.vehicleId,
    plate: input.plateRaw,
    plateNormalized: input.plateNormalized,
    cameraId: input.cameraId,
    cameraName,
    checkpointId: checkpointNote.checkpointId,
    phone: phone || null,
    color,
    category,
    ownerName,
    body,
    taxStatus: 'RED',
    establishesViolation: false,
    whatsappOk: whatsapp.ok,
    whatsappError: whatsapp.ok ? null : whatsapp.error || null,
    whatsappId: whatsapp.id || null,
    checkpointAlertId: checkpointNote._id,
    provider: 'ultramsg',
    source: input.source,
    at: new Date().toISOString(),
  })

  await writeAudit(
    db,
    { id: 'system', role: 'system' },
    {
      action: whatsapp.ok ? 'ops:tax-due-alert' : 'ops:tax-due-checkpoint-alert',
      resource: 'vehicle',
      resourceId: String(input.vehicleId),
      meta: {
        plate: input.plateRaw,
        color,
        category,
        cameraId: input.cameraId,
        detectionId: input.detectionId,
        source: input.source,
        whatsappOk: whatsapp.ok,
        checkpointAlertId: checkpointNote._id,
        notice: 'Tax reminder + checkpoint alert — not a violation. Licence unused.',
      },
    },
    '',
  )

  return {
    sent: whatsapp.ok,
    checkpointAlert: true,
    phone: phone || null,
    body,
    color,
    category,
    error: whatsapp.ok ? null : whatsapp.error || null,
  }
}
