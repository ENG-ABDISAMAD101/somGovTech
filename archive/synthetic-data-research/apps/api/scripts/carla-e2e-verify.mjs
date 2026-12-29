/**
 * Phase 10 end-to-end verification (no live CARLA).
 * Mode: simulated — bridge publisher → API → tax → events feed → analytics → RBAC.
 *
 * Usage: node apps/api/scripts/carla-e2e-verify.mjs
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const API = process.env.SOMGOV_API_URL || 'http://127.0.0.1:4000'
const CV = process.env.CV_INGEST_TOKEN || 'dev-cv-ingest-token'
const __dirname = dirname(fileURLToPath(import.meta.url))
const OUT_DIR = join(__dirname, '../../../apps/carla-cctv/out/phase10_e2e')

const EXPECTED = [
  { plate: 'MOG-1024', display: 'PAID', tax: 'GREEN' },
  { plate: 'MOG-2045', display: 'UNPAID', tax: 'RED' },
  { plate: 'MOG-3108', display: 'EXPIRED', tax: 'GREEN' },
  { plate: 'MOG-4512', display: 'UNPAID', tax: 'RED' },
  { plate: 'MOG-5620', display: 'PAID', tax: 'GREEN' },
  { plate: 'MOG-6731', display: 'UNKNOWN', tax: 'GRAY' },
  { plate: 'MOG-7842', display: 'PAID', tax: 'GREEN' },
  { plate: 'MOG-8953', display: 'UNPAID', tax: 'RED' },
  { plate: 'MOG-9064', display: 'EXPIRED', tax: 'GREEN' },
  { plate: 'MOG-1175', display: 'PAID', tax: 'GREEN' },
  { plate: 'MOG-2286', display: 'UNPAID', tax: 'RED' },
  { plate: 'MOG-3397', display: 'PAID', tax: 'GREEN' },
  { plate: 'MOG-4408', display: 'UNKNOWN', tax: 'GRAY' },
  { plate: 'MOG-5519', display: 'PAID', tax: 'GREEN' },
  { plate: 'MOG-6621', display: 'UNPAID', tax: 'RED' },
]

const tinyJpeg =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAf/CABEIAAEAAQMBIgACEQEDEQH/xAAUAAEAAAAAAAAAAAAAAAAAAAAK/9oACAEBAAAAAD8Af//EABQBAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQIQAAAAf//EABQBAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQMQAAAAf//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAT8Af//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQIBAT8Af//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQMBAT8Af//Z'

async function json(method, path, { token, cvToken, body } = {}) {
  const headers = { 'content-type': 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  if (cvToken) headers['x-cv-token'] = cvToken
  const res = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let data
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = { raw: text.slice(0, 200) }
  }
  return { status: res.status, data }
}

function assert(cond, msg, failures) {
  if (!cond) failures.push(msg)
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true })
  const failures = []
  const checks = []

  const health = await json('GET', '/health')
  assert(health.status === 200 && health.data?.ok === true, 'API /health not ok', failures)
  checks.push({ name: 'health', ok: health.status === 200 })

  const login = await json('POST', '/auth/login', {
    body: { email: 'admin@somgov.so', password: 'Mogadishu#Demo1' },
  })
  const token = login.data?.accessToken
  assert(Boolean(token), 'admin login failed', failures)
  checks.push({ name: 'login', ok: Boolean(token) })

  // Seed via CV token (bridge path)
  const seed = await json('POST', '/carla/sim/seed', { cvToken: CV, body: {} })
  assert(seed.status === 200 && seed.data?.ok === true, `seed failed: ${seed.status}`, failures)
  assert(Array.isArray(seed.data?.plates) && seed.data.plates.length >= 15, 'seed did not return 15 plates', failures)
  assert(seed.data?.source === 'simulated', 'seed source must be simulated', failures)
  checks.push({ name: 'seed', ok: seed.status === 200, plates: seed.data?.plates?.length })

  // Heartbeat + frame
  const hb = await json('POST', '/carla/cameras/cam-cctv-01/heartbeat', {
    cvToken: CV,
    body: {
      connected: true,
      fps: 8.5,
      frameBase64: tinyJpeg,
      frameMime: 'image/jpeg',
      metrics: { phase: 10, mode: 'simulated', e2e_ms: 42 },
    },
  })
  assert(hb.status === 200 && hb.data?.ok === true, 'heartbeat failed', failures)
  checks.push({ name: 'heartbeat', ok: hb.status === 200 })

  // Publish all 15 plates (multi-vehicle simulated wave)
  const publishResults = []
  for (let i = 0; i < EXPECTED.length; i++) {
    const row = EXPECTED[i]
    const t0 = Date.now()
    const pub = await json('POST', '/carla/anpr/events', {
      cvToken: CV,
      body: {
        cameraId: 'cam-cctv-01',
        recognizedPlate: row.plate,
        ocrConfidence: 0.92,
        ocrStatus: 'OK',
        vehicleTrackingId: String(1000 + i),
        vehicleClass: i % 5 === 0 ? 'truck' : 'car',
        detectionConfidence: 0.88,
        source: 'simulated',
        frameBase64: tinyJpeg,
        latenciesMs: { vehicle_ms: 12, plate_ms: 8, ocr_ms: 40, e2e_ms: 60 },
        ingestToDetections: true,
      },
    })
    const ms = Date.now() - t0
    const display = pub.data?.event?.display?.displayStatus
    const tax = pub.data?.event?.taxStatus
    const ok =
      pub.status === 200 &&
      display === row.display &&
      (tax === row.tax || (row.tax === 'GRAY' && (tax === 'GRAY' || tax === null)))
    if (!ok) {
      failures.push(
        `publish ${row.plate}: status=${pub.status} display=${display} expected=${row.display} tax=${tax} expectedTax=${row.tax}`,
      )
    }
    // establishesViolation must stay false
    if (pub.data?.event?.establishesViolation !== false) {
      failures.push(`publish ${row.plate}: establishesViolation must be false`)
    }
    publishResults.push({
      plate: row.plate,
      ok,
      display,
      tax,
      ms,
      eventId: pub.data?.event?.eventId,
    })
  }
  checks.push({
    name: 'publish_15',
    ok: publishResults.every((r) => r.ok),
    matched: publishResults.filter((r) => r.ok).length,
  })

  // Reject non-simulated source
  const badSource = await json('POST', '/carla/anpr/events', {
    cvToken: CV,
    body: {
      recognizedPlate: 'MOG-1024',
      ocrConfidence: 0.9,
      ocrStatus: 'OK',
      source: 'live',
    },
  })
  assert(badSource.status === 400, 'must reject source!=simulated', failures)
  checks.push({ name: 'reject_live_source', ok: badSource.status === 400 })

  // Auth required for feed
  const noAuth = await json('GET', '/carla/anpr/events?limit=5')
  assert(noAuth.status === 401 || noAuth.status === 403, 'events must require auth', failures)
  checks.push({ name: 'rbac_events_no_auth', ok: noAuth.status === 401 || noAuth.status === 403 })

  const events = await json('GET', '/carla/anpr/events?limit=40', { token })
  assert(events.status === 200 && Array.isArray(events.data?.events), 'events feed failed', failures)
  assert((events.data?.events?.length || 0) >= 15, 'events feed missing published plates', failures)
  checks.push({ name: 'events_feed', ok: events.status === 200, count: events.data?.events?.length })

  // Tax lookups for key plates
  for (const sample of [
    { plate: 'MOG-1024', display: 'PAID' },
    { plate: 'MOG-2045', display: 'UNPAID' },
    { plate: 'MOG-3108', display: 'EXPIRED' },
  ]) {
    const tax = await json('GET', `/carla/vehicles/${sample.plate}/tax-status`, { token })
    const d = tax.data?.display?.displayStatus
    assert(tax.status === 200 && d === sample.display, `tax-status ${sample.plate} got ${d}`, failures)
  }
  checks.push({ name: 'tax_status_samples', ok: true })

  const analytics = await json('GET', '/carla/traffic/analytics', { token })
  assert(analytics.status === 200 && (analytics.data?.eventCount || 0) >= 15, 'analytics eventCount low', failures)
  assert(analytics.data?.source === 'simulated', 'analytics source', failures)
  checks.push({
    name: 'analytics',
    ok: analytics.status === 200,
    eventCount: analytics.data?.eventCount,
    byTax: analytics.data?.byTax,
  })

  const status = await json('GET', '/carla/cameras/cam-cctv-01/status', { token })
  assert(status.status === 200, 'camera status failed', failures)
  checks.push({
    name: 'camera_status',
    ok: status.status === 200,
    live: status.data?.live?.connectionStatus || status.data?.camera?.connectionStatus,
  })

  const frame = await fetch(`${API}/carla/cameras/cam-cctv-01/frame`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  assert(frame.status === 200, 'camera frame failed', failures)
  checks.push({ name: 'camera_frame', ok: frame.status === 200, bytes: (await frame.arrayBuffer()).byteLength })

  // Ensure demo public user has PUBLIC role, then verify ANPR feed is denied (no detection:read).
  await json('PATCH', '/users/user-public', { token, body: { role: 'PUBLIC' } })
  const publicLogin = await json('POST', '/auth/login', {
    body: { email: 'public@somgov.so', password: 'Mogadishu#Demo1' },
  })
  const publicToken = publicLogin.data?.accessToken
  const publicRole = publicLogin.data?.user?.role
  if (publicToken && publicRole === 'PUBLIC') {
    const denied = await json('GET', '/carla/anpr/events?limit=5', { token: publicToken })
    assert(denied.status === 403 || denied.status === 401, `public must not read ANPR events (got ${denied.status})`, failures)
    checks.push({ name: 'rbac_public_denied', ok: denied.status === 403 || denied.status === 401, role: publicRole })
  } else {
    checks.push({ name: 'rbac_public_denied', ok: false, note: 'public login/role unavailable', role: publicRole })
    failures.push(`public login/role failed role=${publicRole}`)
  }

  const passed = failures.length === 0
  const report = {
    phase: 10,
    mode: 'simulated',
    passed,
    api: API,
    failures,
    checks,
    publishResults,
    live_carla: 'deferred — Kaggle bridge to public SOMGOV_API_URL still required for live RGB path',
    note: 'Detections never establish a violation; tax and licence stay separate fields.',
  }
  const outPath = join(OUT_DIR, 'phase10_report.json')
  writeFileSync(outPath, JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ phase: 10, mode: 'simulated', passed, failures: failures.length, checks: checks.length }, null, 2))
  if (failures.length) {
    console.error('FAILURES:')
    for (const f of failures) console.error(' -', f)
  }
  console.log('WROTE', outPath)
  process.exit(passed ? 0 : 2)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
