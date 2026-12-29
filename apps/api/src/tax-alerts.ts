import { randomUUID } from 'node:crypto'
import type { Db } from 'mongodb'
import type { EventBus } from './bus'
import { writeAudit } from './audit'

/**
 * In-app checkpoint reminder when a live or recorded CCTV read matches a registry plate whose tax is RED.
 * No outbound messages: the WhatsApp/UltraMsg sender is archived (archive/whatsapp/). Never a violation.
 * Licence status is not used here; tax and licence stay separate.
 */

const lastAlerted = new Map<string, number>()

function normalizeKey(plate: string) {
  return String(plate || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
}

function cooldownMs() {
  const minutes = Number(process.env.TAX_ALERT_COOLDOWN_MINUTES || 60)
  return Math.max(5, minutes) * 60_000
}

/** True when a tax reminder for this plate was raised recently (skip re-ingest spam). */
export function taxAlertOnCooldown(plateNormalized: string) {
  const key = normalizeKey(plateNormalized)
  if (!key) return false
  return Date.now() - (lastAlerted.get(key) || 0) < cooldownMs()
}

/** Live camera + Traffic (/traffic recorded scenes). Simulated/demo feeds never alert. */
const ALERT_SOURCES = new Set(['live', 'recorded'])

export async function maybeAlertTaxDue(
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
    /**
     * Must be set true only by a path where a person (or a non-AI registry list) has confirmed the identity.
     * A plate read by OCR or by the legacy heuristic, however confident or exact, is an unverified AI
     * observation and never raises a reminder. No automatic caller sets this.
     */
    humanVerified?: boolean
  },
) {
  if (input.humanVerified !== true) return { skipped: 'unverified_ai_observation' as const }
  if (process.env.TAX_ALERTS === 'false') return { skipped: 'disabled' as const }
  if (!ALERT_SOURCES.has(input.source)) return { skipped: 'not_ops_feed' as const }
  if (input.taxStatus !== 'RED') return { skipped: 'not_due' as const }
  if (!input.vehicleId) return { skipped: 'no_vehicle' as const }
  const key = normalizeKey(input.plateNormalized)
  if (taxAlertOnCooldown(key)) return { skipped: 'cooldown' as const }
  lastAlerted.set(key, Date.now())

  const camera = await db.collection('cameras').findOne({ _id: input.cameraId })
  const vehicle = await db.collection('vehicles').findOne({ _id: input.vehicleId })
  const color = vehicle?.color ? String(vehicle.color) : null
  const category = String(vehicle?.category || 'vehicle')
  const cameraName = camera?.name ? String(camera.name) : String(input.cameraId)
  const checkpointId = camera?.checkpointId ? String(camera.checkpointId) : null
  const district = camera?.district ? String(camera.district) : vehicle?.district ? String(vehicle.district) : null

  const note = {
    _id: randomUUID(),
    userId: null,
    checkpointId,
    district,
    title: `TAX DUE · ${input.plateRaw}`,
    body: [
      `Plate ${input.plateRaw}`,
      color ? `color ${color}` : null,
      `class ${category}`,
      `camera ${cameraName}`,
      'Tax RED — reminder only, not a violation.',
    ]
      .filter(Boolean)
      .join(' · '),
    kind: 'tax_due',
    severity: 'high',
    plate: input.plateRaw,
    plateNormalized: key,
    vehicleId: input.vehicleId,
    cameraId: input.cameraId,
    color,
    category,
    taxStatus: 'RED',
    detectionId: input.detectionId,
    establishesViolation: false,
    read: false,
    source: input.source,
    at: new Date().toISOString(),
    expireAt: new Date(Date.now() + 7 * 86400000),
  }
  await db.collection('notifications').insertOne(note)
  if (input.bus) {
    await input.bus.publish('alerts', note)
    await input.bus.publish('tax-alerts', note)
  }

  await writeAudit(
    db,
    { id: 'system', role: 'system' },
    {
      action: 'ops:tax-due-checkpoint-alert',
      resource: 'vehicle',
      resourceId: String(input.vehicleId),
      meta: {
        plate: input.plateRaw,
        cameraId: input.cameraId,
        detectionId: input.detectionId,
        source: input.source,
        checkpointAlertId: note._id,
        notice: 'In-app checkpoint reminder only — not a violation. No external message sent.',
      },
    },
    '',
  )
  return { checkpointAlert: true, checkpointAlertId: note._id }
}
