import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { maybeAlertTaxDue } from './tax-alerts'
import {
  assertIngestSourceAllowed,
  evaluateCvFrame,
  parseCvFrame,
  resolveDemoSample,
  verifyObservation,
} from './cv-contract'

// Pure, in-memory fixtures only: no database, no network, no real registry. All plates are fictional.
const FICTIONAL = { _id: 'v-demo-1', plate: { normalized: 'KKV1963' }, category: 'car', taxStatus: 'GREEN' as const }
const UNPAID = { _id: 'v-demo-2', plate: { normalized: 'HRT1559' }, category: 'car', taxStatus: 'RED' as const }
const registry = (rows: Array<Record<string, unknown>>) => async (plates: string[]) =>
  new Map(rows.filter((r) => plates.includes((r.plate as { normalized: string }).normalized)).map((r) => [(r.plate as { normalized: string }).normalized, r]))
const down = async (): Promise<Map<string, Record<string, unknown>>> => { throw new Error('registry down') }

const read = (over: Record<string, unknown> = {}) => ({
  detectionStatus: 'plate_read', source: 'live', systemError: false, manualReview: false, reviewReasons: [],
  detections: [{ plate: 'KKV1963', rawText: 'KKV 1963', ocrConfidence: 0.98, detectionConfidence: 0.8, bbox: { x: 0.1, y: 0.2, w: 0.2, h: 0.1 }, reviewReasons: [] }],
  ...over,
})

describe('CV response mapping', () => {
  it('maps a successful read and keeps raw text separate from the normalized key', async () => {
    const e = await evaluateCvFrame(read(), registry([FICTIONAL]))
    assert.equal(e.items.length, 1)
    assert.equal(e.items[0].observation.rawText, 'KKV 1963')
    assert.equal(e.items[0].observation.plate, 'KKV1963')
    assert.equal(e.items[0].verification.outcome, 'candidate_match')
    assert.equal(e.items[0].verification.identityVerified, false)
    assert.equal(e.items[0].verification.humanVerificationRequired, true)
    assert.equal(e.items[0].verification.establishesViolation, false)
  })
  it('low-confidence OCR goes to manual review even when the plate exists in the registry', async () => {
    const e = await evaluateCvFrame(read({ detections: [{ plate: 'KKV1963', ocrConfidence: 0.4, detectionConfidence: 0.7 }] }), registry([FICTIONAL]))
    assert.equal(e.items[0].verification.outcome, 'manual_review')
    assert.ok(e.items[0].verification.reasons.includes('low_ocr_confidence'))
  })
  it('a confident but wrong read is never a verified identity; unmatched text is no_registry_match, not unregistered', async () => {
    const e = await evaluateCvFrame(read({ detections: [{ plate: 'KKV196', rawText: 'KKV196', ocrConfidence: 0.98 }] }), registry([FICTIONAL]))
    const v = e.items[0].verification
    assert.equal(v.outcome, 'no_registry_match')
    assert.equal(v.unregisteredConfirmed, false)
    assert.equal(v.registry.complete, false)
    assert.equal(v.registry.fictional, true)
  })
  it('a CV-flagged unsupported format is manual review, not a conclusion', async () => {
    const e = await evaluateCvFrame(read({ detections: [{ plate: '706', ocrConfidence: 1, reviewReasons: ['unsupported_format'] }] }), registry([]))
    assert.equal(e.items[0].verification.outcome, 'manual_review')
    assert.ok(e.items[0].verification.reasons.includes('unsupported_format'))
  })
  for (const status of ['no_plate', 'ocr_failed', 'ocr_unavailable', 'model_unavailable', 'inference_error', 'invalid_input']) {
    it(`status ${status} yields no observation and never an unregistered conclusion`, async () => {
      const e = await evaluateCvFrame({ detectionStatus: status, source: 'live', detections: [] }, registry([FICTIONAL]))
      assert.equal(e.items.length, 0)
      assert.equal(e.frameVerification.outcome, 'manual_review')
      assert.equal(e.frameVerification.unregisteredConfirmed, false)
      assert.equal(e.frame.systemError, ['model_unavailable', 'inference_error', 'invalid_input'].includes(status))
    })
  }
  it('registry outage is manual review (registry_unavailable), never no-match', async () => {
    const e = await evaluateCvFrame(read(), down)
    assert.equal(e.registryAvailable, false)
    assert.equal(e.items[0].verification.outcome, 'manual_review')
    assert.ok(e.items[0].verification.reasons.includes('registry_unavailable'))
    assert.equal(e.items[0].vehicle, null)
  })
  it('multiple plates are verified individually with their own confidences', async () => {
    const e = await evaluateCvFrame(read({ detections: [
      { plate: 'KKV1963', ocrConfidence: 0.98, detectionConfidence: 0.9 },
      { plate: 'HRT1559', ocrConfidence: 0.51, detectionConfidence: 0.4 },
      { plate: 'ZZZ0000', ocrConfidence: 0.95, detectionConfidence: 0.7 },
    ] }), registry([FICTIONAL, UNPAID]))
    assert.deepEqual(e.items.map((i) => i.verification.outcome), ['candidate_match', 'manual_review', 'no_registry_match'])
    assert.deepEqual(e.items.map((i) => i.observation.ocrConfidence), [0.98, 0.51, 0.95])
    assert.deepEqual(e.items.map((i) => i.observation.detectionConfidence), [0.9, 0.4, 0.7])
  })
  it('missing OCR confidence is never invented', async () => {
    const e = await evaluateCvFrame(read({ detections: [{ plate: 'KKV1963' }] }), registry([FICTIONAL]))
    assert.equal(e.items[0].observation.ocrConfidence, null)
    assert.equal(e.items[0].verification.outcome, 'manual_review')
  })
  it('backward compatible: an older CV response without detectionStatus still parses', () => {
    const f = parseCvFrame({ found: true, plate: 'kkv-1963', ocrConfidence: 0.9, source: 'live', detections: [{ plate: 'KKV1963', ocrConfidence: 0.9, bbox: { x: 0, y: 0, w: 1, h: 1 } }] })
    assert.equal(f.legacy, true)
    assert.equal(f.detectionStatus, 'legacy')
    assert.equal(f.observations[0].plate, 'KKV1963')
    assert.equal(f.observations[0].rawText, null)
  })
  it('garbage or hostile responses become a system error, not a plate', () => {
    for (const bad of [null, 'x', 42, [], { detectionStatus: 'weird' }]) {
      const f = parseCvFrame(bad)
      assert.equal(f.systemError, true)
      assert.equal(f.observations.length, 0)
    }
    assert.equal(parseCvFrame({ detections: [{ plate: 'AB1234', ocrConfidence: 7 }] }).observations[0].ocrConfidence, null)
  })
  it('a simulated source is always manual review', () => {
    const v = verifyObservation({ systemError: false, detectionStatus: 'plate_read', source: 'simulated' },
      { rawText: 'X', plate: 'KKV1963', ocrConfidence: 0.99, detectionConfidence: 1, bbox: null, manualReview: false, reviewReasons: [], detector: null, formatStatus: null, note: '' },
      { available: true, vehicle: FICTIONAL })
    assert.equal(v.outcome, 'manual_review')
  })
})

describe('tax semantics and reminders', () => {
  it('reports what the status means (paid/verified, not valid/expired)', async () => {
    const e = await evaluateCvFrame(read({ detections: [{ plate: 'HRT1559', ocrConfidence: 0.97 }] }), registry([UNPAID]))
    assert.equal(e.items[0].taxStatus, 'RED')
    assert.match(String(e.items[0].verification.taxMeaning), /unpaid, not necessarily overdue or expired/)
  })
})

describe('simulation isolation', () => {
  it('the CV token path rejects simulated detections; demo users may submit labelled ones', () => {
    assert.throws(() => assertIngestSourceAllowed(true, 'simulated'), /Simulated detections cannot be ingested/)
    assert.doesNotThrow(() => assertIngestSourceAllowed(true, 'live'))
    assert.doesNotThrow(() => assertIngestSourceAllowed(true, 'recorded'))
    assert.doesNotThrow(() => assertIngestSourceAllowed(false, 'simulated'))
  })
  it('demo flow: CV unreachable, refusing or simulated falls back to a fixture labelled simulated', () => {
    for (const cv of [null, { ok: false, status: 409, json: null }, { ok: true, status: 200, json: { plate: 'MGD-4821', source: 'simulated' } }, { ok: true, status: 200, json: { plate: '', source: 'live' } }]) {
      const s = resolveDemoSample(cv)
      assert.equal(s.source, 'simulated')
      assert.equal(s.fixture, true)
      assert.match(s.note, /SIMULATED/)
    }
  })
  it('demo flow: a real CV reading keeps its own confidences and source', () => {
    const s = resolveDemoSample({ ok: true, status: 200, json: { plate: 'KKV1963', ocrConfidence: 0.81, detectionConfidence: 0.66, source: 'recorded' } })
    assert.deepEqual([s.fixture, s.source, s.ocrConfidence, s.detectionConfidence], [false, 'recorded', 0.81, 0.66])
  })
})

describe('automatic tax reminders are disabled for AI observations', () => {
  const base = { plateRaw: 'HRT-1559', plateNormalized: 'HRT1559', taxStatus: 'RED', vehicleId: 'v-demo-2', detectionId: 'd1', cameraId: 'cam-x' }
  const boom = new Proxy({}, { get() { throw new Error('database must not be touched') } }) as never
  for (const source of ['live', 'recorded', 'simulated']) {
    it(`exact, RED, ${source}: skipped without touching the database`, async () => {
      assert.deepEqual(await maybeAlertTaxDue(boom, { ...base, source }), { skipped: 'unverified_ai_observation' })
      assert.deepEqual(await maybeAlertTaxDue(boom, { ...base, source, humanVerified: false }), { skipped: 'unverified_ai_observation' })
    })
  }
})
