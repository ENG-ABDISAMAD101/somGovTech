import type { DataSource, TaxStatus } from '@somgov/shared'
import { HttpError } from './http'

/**
 * CV service -> backend mapping and verification semantics.
 *
 * Everything here is an AI-derived PRELIMINARY OBSERVATION. Nothing in this file establishes a vehicle's
 * identity, a legal violation or an enforcement action; a person must verify. In particular:
 *  - "no registry match" is never "unregistered" (the demo registry is fictional, incomplete, and a
 *    misread plate also matches nothing);
 *  - OCR failure, no plate, model/inference errors, unsupported formats and registry outages are reported
 *    as such and never become a registry conclusion;
 *  - high OCR confidence alone does not make an identity.
 * Pure functions only (no database, no network) so they can be tested with plain fixtures.
 */

export type CvDetectionStatus =
  | 'plate_read'
  | 'low_confidence_ocr'
  | 'ocr_failed'
  | 'ocr_unavailable'
  | 'no_plate'
  | 'model_unavailable'
  | 'inference_error'
  | 'invalid_input'
  | 'plate_read_heuristic'
  | 'no_plate_heuristic'
  | 'legacy'
  | 'invalid_cv_response'

const SYSTEM_ERROR_STATUSES = new Set<string>(['model_unavailable', 'inference_error', 'invalid_input', 'invalid_cv_response'])
const KNOWN_STATUSES = new Set<string>([
  'plate_read', 'low_confidence_ocr', 'ocr_failed', 'ocr_unavailable', 'no_plate', 'model_unavailable', 'inference_error',
  'invalid_input', 'plate_read_heuristic', 'no_plate_heuristic',
])

export interface CvBox {
  x: number
  y: number
  w: number
  h: number
}

export interface CvObservation {
  /** Exactly what OCR read (null when an older CV service did not send it). Never rewritten. */
  rawText: string | null
  /** Upper-case alphanumerics only. A lookup key, not an identity. */
  plate: string
  ocrConfidence: number | null
  detectionConfidence: number | null
  bbox: CvBox | null
  manualReview: boolean
  reviewReasons: string[]
  detector: string | null
  formatStatus: string | null
  note: string
}

export interface CvFrame {
  detectionStatus: CvDetectionStatus
  source: DataSource
  systemError: boolean
  manualReview: boolean
  reviewReasons: string[]
  observations: CvObservation[]
  plateBoxes: Array<{ bbox: CvBox | null; detectionConfidence: number | null; rawText: string | null; ocrStatus: string | null }>
  detector: string | null
  legacy: boolean
  note: string
}

const asObject = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
const unit = (v: unknown): number | null => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) return null
  return v
}
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((s) => s.slice(0, 64)).slice(0, 12) : [])
export const normalizePlateKey = (raw: unknown): string => String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')

function box(v: unknown): CvBox | null {
  const o = asObject(v)
  if (!o) return null
  const c = (n: unknown) => Math.max(0, Math.min(1, Number(n ?? 0) || 0))
  return { x: c(o.x), y: c(o.y), w: c(o.w), h: c(o.h) }
}

function observation(row: Record<string, unknown>, fallbackDetectionConf: number | null): CvObservation | null {
  const plate = normalizePlateKey(row.plate ?? row.normalizedPlate)
  if (!plate) return null
  const rawText = typeof row.rawText === 'string' ? row.rawText : null
  return {
    rawText,
    plate,
    ocrConfidence: unit(row.ocrConfidence),
    detectionConfidence: unit(row.detectionConfidence) ?? fallbackDetectionConf,
    bbox: box(row.bbox),
    manualReview: row.manualReview === true || strList(row.reviewReasons).length > 0,
    reviewReasons: strList(row.reviewReasons),
    detector: typeof row.detector === 'string' ? row.detector : null,
    formatStatus: typeof row.formatStatus === 'string' ? row.formatStatus : null,
    note: typeof row.note === 'string' ? row.note.slice(0, 200) : '',
  }
}

/** Never throws. Anything unreadable becomes systemError, not a plate. Older CV responses still parse. */
export function parseCvFrame(json: unknown): CvFrame {
  const o = asObject(json)
  if (!o) {
    return { detectionStatus: 'invalid_cv_response', source: 'live', systemError: true, manualReview: false, reviewReasons: [],
      observations: [], plateBoxes: [], detector: null, legacy: false, note: 'CV response was not a JSON object' }
  }
  const rawStatus = typeof o.detectionStatus === 'string' ? o.detectionStatus : null
  const legacy = rawStatus === null
  const src = o.source === 'simulated' || o.source === 'recorded' || o.source === 'live' ? o.source : 'live'
  const topDetectionConf = unit(o.detectionConfidence)
  const rows = Array.isArray(o.detections) ? o.detections.map(asObject).filter((r): r is Record<string, unknown> => Boolean(r)) : []
  let observations = rows.map((r) => observation(r, null)).filter((r): r is CvObservation => Boolean(r))
  if (!observations.length && (o.plate || o.normalizedPlate)) {
    const single = observation({ ...o, bbox: undefined }, topDetectionConf)
    if (single) observations = [single]
  }
  const plateBoxes = (Array.isArray(o.plateBoxes) ? o.plateBoxes : []).map(asObject).filter((r): r is Record<string, unknown> => Boolean(r)).map((b) => ({
    bbox: box(b.bbox), detectionConfidence: unit(b.detectionConfidence), rawText: typeof b.rawText === 'string' ? b.rawText : null,
    ocrStatus: typeof b.ocrStatus === 'string' ? b.ocrStatus : null,
  }))
  let status: CvDetectionStatus
  if (rawStatus && KNOWN_STATUSES.has(rawStatus)) status = rawStatus as CvDetectionStatus
  else if (rawStatus) status = 'invalid_cv_response'
  else status = 'legacy'
  return {
    detectionStatus: status,
    source: src,
    systemError: o.systemError === true || SYSTEM_ERROR_STATUSES.has(status),
    manualReview: o.manualReview === true,
    reviewReasons: strList(o.reviewReasons),
    observations,
    plateBoxes,
    detector: typeof o.detector === 'string' ? o.detector : null,
    legacy,
    note: typeof o.note === 'string' ? o.note.slice(0, 300) : '',
  }
}

// --------------------------------------------------------------------------- verification

export interface RegistryContext {
  name: string
  fictional: boolean
  authoritative: false
  complete: false
}

/** The code can never prove a registry is complete or authoritative, so it never claims either. */
export function registryContext(env: Record<string, string | undefined> = process.env): RegistryContext {
  return {
    name: env.REGISTRY_NAME?.trim() || 'SomGov fictional demo registry',
    fictional: (env.REGISTRY_FICTIONAL ?? '1') !== '0',
    authoritative: false,
    complete: false,
  }
}

export const TAX_MEANING: Record<TaxStatus, string> = {
  GREEN: 'Every assessment is fully paid and the payments are verified. This is paid/verified, not a due-date or "valid until" check.',
  RED: 'At least one assessment is not fully paid. This is unpaid, not necessarily overdue or expired.',
  GRAY: 'No assessment on record, or paid but not yet verified. Tax status is unknown.',
}

export type VerificationOutcome = 'candidate_match' | 'no_registry_match' | 'manual_review'

export interface Verification {
  outcome: VerificationOutcome
  reasons: string[]
  /** Set only for candidate_match, or for a manual_review that still has an exact-text registry candidate. */
  taxStatus: TaxStatus | null
  taxMeaning: string | null
  candidateOnly: boolean
  identityVerified: false
  unregisteredConfirmed: false
  humanVerificationRequired: true
  establishesViolation: false
  registry: RegistryContext
}

export interface Lookup {
  available: boolean
  vehicle: Record<string, unknown> | null
}

export function ocrThreshold(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.OCR_CONFIDENCE_THRESHOLD)
  return Number.isFinite(n) && n >= 0 && n <= 1 && env.OCR_CONFIDENCE_THRESHOLD ? n : 0.75
}

export function verifyObservation(
  frame: Pick<CvFrame, 'systemError' | 'detectionStatus' | 'source'>,
  obs: CvObservation | null,
  lookup: Lookup,
  opts: { threshold?: number; registry?: RegistryContext } = {},
): Verification {
  const threshold = opts.threshold ?? ocrThreshold()
  const registry = opts.registry ?? registryContext()
  const reasons: string[] = []
  if (frame.systemError) reasons.push(`cv_${frame.detectionStatus}`)
  if (frame.source === 'simulated') reasons.push('simulated_source')
  if (!obs || !obs.plate) reasons.push(`no_plate_text:${frame.detectionStatus}`)
  if (obs && obs.plate) {
    if (obs.ocrConfidence === null) reasons.push('ocr_confidence_missing')
    else if (obs.ocrConfidence < threshold) reasons.push('low_ocr_confidence')
    for (const r of obs.reviewReasons) if (!reasons.includes(r)) reasons.push(r)
    if (obs.manualReview && !obs.reviewReasons.length) reasons.push('cv_flagged_manual_review')
  }
  if (!lookup.available) reasons.push('registry_unavailable')

  const vehicle = lookup.available ? lookup.vehicle : null
  const tax = (vehicle?.taxStatus as TaxStatus | undefined) ?? null
  const base = {
    identityVerified: false as const, unregisteredConfirmed: false as const, humanVerificationRequired: true as const,
    establishesViolation: false as const, registry,
  }
  if (reasons.length) {
    return { outcome: 'manual_review', reasons, taxStatus: tax, taxMeaning: tax ? TAX_MEANING[tax] : null, candidateOnly: Boolean(vehicle), ...base }
  }
  if (vehicle) {
    return { outcome: 'candidate_match', reasons: [], taxStatus: tax, taxMeaning: tax ? TAX_MEANING[tax] : null, candidateOnly: true, ...base }
  }
  return {
    outcome: 'no_registry_match',
    reasons: ['no_exact_record_in_registry'],
    taxStatus: null, taxMeaning: null, candidateOnly: false,
    ...base,
  }
}

export interface EvaluatedItem {
  observation: CvObservation
  vehicle: Record<string, unknown> | null
  taxStatus: TaxStatus | null
  verification: Verification
}

export interface EvaluatedFrame {
  frame: CvFrame
  registryAvailable: boolean
  items: EvaluatedItem[]
  /** Verification for a frame with no usable observation (no plate, OCR failed, system error ...). */
  frameVerification: Verification
}

/** Parse the CV response, look every plate up exactly once, and verify each observation on its own. */
export async function evaluateCvFrame(
  raw: unknown,
  lookup: (plates: string[]) => Promise<Map<string, Record<string, unknown>>>,
  opts: { threshold?: number; registry?: RegistryContext } = {},
): Promise<EvaluatedFrame> {
  const frame = parseCvFrame(raw)
  let registry = new Map<string, Record<string, unknown>>()
  let available = true
  const keys = [...new Set(frame.observations.map((o) => o.plate))]
  if (keys.length) {
    try {
      registry = await lookup(keys)
    } catch {
      available = false                     // an outage is "unable to verify", never "no match"
    }
  }
  const items = frame.observations.map((observation): EvaluatedItem => {
    const vehicle = available ? registry.get(observation.plate) ?? null : null
    const verification = verifyObservation(frame, observation, { available, vehicle }, opts)
    return { observation, vehicle, taxStatus: (vehicle?.taxStatus as TaxStatus | undefined) ?? null, verification }
  })
  return { frame, registryAvailable: available, items, frameVerification: verifyObservation(frame, null, { available, vehicle: null }, opts) }
}

// --------------------------------------------------------------------------- ingestion and demo guards

/** The CV service (token-authenticated) must never push simulated detections into real ingestion. */
export function assertIngestSourceAllowed(viaCvToken: boolean, source: DataSource): void {
  if (viaCvToken && source === 'simulated') {
    throw new HttpError(422, 'Simulated detections cannot be ingested by the CV service', 'SIMULATED_REJECTED')
  }
}

export interface DemoSample {
  plateRaw: string
  ocrConfidence: number
  detectionConfidence: number
  source: DataSource
  note: string
  /** True when the values come from the backend's own labelled fixture, not from CV inference. */
  fixture: boolean
}

export const DEMO_FIXTURE_PLATE = 'MGD-4821'

/**
 * Demo flow input. A real CV reading is used as read (its own confidences, never boosted). When the CV service
 * is down, refuses, or only returns its own simulated sample, the flow runs on a backend fixture that is
 * labelled simulated everywhere. A failed real inference never turns into a "successful" real reading.
 */
export function resolveDemoSample(cv: { ok: boolean; status: number; json: unknown } | null): DemoSample {
  const o = cv?.ok ? asObject(cv.json) : null
  const plate = o ? normalizePlateKey(o.plate) : ''
  const src = o?.source
  if (o && plate && (src === 'live' || src === 'recorded')) {
    return {
      plateRaw: String(o.plate), ocrConfidence: unit(o.ocrConfidence) ?? 0, detectionConfidence: unit(o.detectionConfidence) ?? 0,
      source: src, note: typeof o.note === 'string' ? o.note : 'CV service read the sample frame.', fixture: false,
    }
  }
  const why = !cv ? 'the CV service was not reachable' : !cv.ok ? `the CV service refused the sample request (HTTP ${cv.status})` : 'the CV service only offered a simulated sample'
  return {
    plateRaw: DEMO_FIXTURE_PLATE, ocrConfidence: 0.96, detectionConfidence: 0.94, source: 'simulated', fixture: true,
    note: `SIMULATED backend demo fixture (fictional plate, placeholder confidences), not CV inference: ${why}.`,
  }
}
