import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'

process.env.NODE_ENV = 'test'
process.env.JWT_SECRET = 'test-secret-test-secret'
process.env.CV_INGEST_TOKEN = 'test-cv-token'
process.env.TRAFFIC_SIMULATOR = 'false'
process.env.OPENROUTER_API_KEY = ''

const { buildApp } = await import('./app.ts')
const { DEMO_PASSWORD } = await import('./seed.ts')

let app: FastifyInstance

async function login(email: string) {
  const response = await app.inject({ method: 'POST', url: '/auth/login', payload: { email, password: DEMO_PASSWORD } })
  assert.equal(response.statusCode, 200, response.body)
  return response.json().accessToken as string
}

describe('connected SOMGOV flows', () => {
  before(async () => {
    app = await buildApp()
  })
  after(async () => {
    await app.close()
  })

  it('returns separate tax and licence status for a plate', async () => {
    const access = await login('checkpoint@somgov.so')
    const response = await app.inject({
      method: 'GET',
      url: '/vehicles/lookup?plate=MGD-4821',
      headers: { authorization: `Bearer ${access}` },
    })
    const body = response.json()
    assert.equal(response.statusCode, 200)
    assert.equal(body.vehicle.taxStatus, 'GREEN')
    assert.equal(body.vehicle.licenseStatus, 'expired')
    assert.equal(body.vehicle.owner.name, 'Amina Hassan')
  })

  it('does not auto-match a low-confidence plate and rejects an offline camera', async () => {
    const low = await app.inject({
      method: 'POST',
      url: '/detections/ingest',
      headers: { 'x-cv-token': 'test-cv-token' },
      payload: {
        cameraId: 'cam-km4',
        plateRaw: 'BN-2290',
        vehicleClass: 'truck',
        detectionConfidence: 0.8,
        ocrConfidence: 0.4,
        source: 'recorded',
      },
    })
    assert.equal(low.statusCode, 200, low.body)
    assert.equal(low.json().vehicleId, null)
    assert.equal(low.json().reviewStatus, 'needs_review')
    assert.equal(low.json().establishesViolation, false)

    const outage = await app.inject({
      method: 'POST',
      url: '/detections/ingest',
      headers: { 'x-cv-token': 'test-cv-token' },
      payload: {
        cameraId: 'cam-outage',
        plateRaw: 'MGD-4821',
        vehicleClass: 'car',
        detectionConfidence: 0.9,
        ocrConfidence: 0.9,
        source: 'live',
      },
    })
    assert.equal(outage.statusCode, 409)
  })

  it('rejects simulated detections sent with the CV service token', async () => {
    const rejected = await app.inject({
      method: 'POST',
      url: '/detections/ingest',
      headers: { 'x-cv-token': 'test-cv-token' },
      payload: { cameraId: 'cam-km4', plateRaw: 'MGD-4821', vehicleClass: 'car', detectionConfidence: 0.9, ocrConfidence: 0.9, source: 'simulated' },
    })
    assert.equal(rejected.statusCode, 422, rejected.body)
    assert.equal(rejected.json().error.code, 'SIMULATED_REJECTED')
  })

  it('never raises a tax reminder from a confident exact AI reading, but keeps preliminary tax info', async () => {
    const plates = ['MGD-4821', 'BN-2290', 'SO-10021', 'HJ-4402', 'DG-7781', 'WZ-1503', 'M3L91']
    const sawRed: string[] = []
    for (const source of ['live', 'recorded'] as const) {
      for (const plateRaw of plates) {
        const r = await app.inject({
          method: 'POST', url: '/detections/ingest', headers: { 'x-cv-token': 'test-cv-token' },
          payload: { cameraId: 'cam-km4', plateRaw, vehicleClass: 'car', detectionConfidence: 0.99, ocrConfidence: 0.99, source },
        })
        assert.equal(r.statusCode, 200, r.body)
        if (r.json().taxStatus === 'RED') sawRed.push(plateRaw)
        assert.equal(r.json().establishesViolation, false)
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.ok(sawRed.length > 0, 'fixture must include an unpaid (RED) vehicle for this test to mean anything')
    assert.equal(await app.db.collection('notifications').countDocuments({ kind: { $in: ['tax_due', 'tax_due_detection'] } }), 0)
  })

  it('exposes payment and deadline summaries beside the legacy tax status', async () => {
    const access = await login('super@somgov.so')
    const get = async (plate: string) => (await app.inject({ method: 'GET', url: `/vehicles/lookup?plate=${plate}`, headers: { authorization: `Bearer ${access}` } })).json().vehicle
    const mgd = await get('MGD-4821')   // GREEN tax, licence expired: independent
    assert.equal(mgd.taxStatus, 'GREEN'); assert.equal(mgd.taxSummary.paymentStatus, 'paid_verified'); assert.equal(mgd.licenseStatus, 'expired')
    const bn = await get('BN-2290')     // partly paid, past its due date
    assert.equal(bn.taxStatus, 'RED'); assert.equal(bn.taxSummary.paymentStatus, 'partially_paid'); assert.equal(bn.taxSummary.outstandingBalance, 300); assert.equal(bn.taxSummary.overdueCount, 1)
    const so = await get('SO-10021')    // no assessment
    assert.equal(so.taxStatus, 'GRAY'); assert.equal(so.taxSummary.paymentStatus, 'no_assessment'); assert.equal(so.taxSummary.missingAssessment, true)
  })

  it('refuses to rewrite financial records through a vehicle update, and leaves them intact', async () => {
    const access = await login('super@somgov.so')
    const before = await app.db.collection('taxAssessments').find({ vehicleId: 'veh-bn2290' }).toArray()
    const payBefore = await app.db.collection('taxPayments').find({ vehicleId: 'veh-bn2290' }).toArray()
    const r = await app.inject({ method: 'PATCH', url: '/vehicles/veh-bn2290', headers: { authorization: `Bearer ${access}` }, payload: { taxStatus: 'GREEN', color: 'green' } })
    assert.equal(r.statusCode, 403, r.body)
    assert.equal(r.json().error.code, 'TAX_STATUS_PROTECTED')
    assert.deepEqual(await app.db.collection('taxAssessments').find({ vehicleId: 'veh-bn2290' }).toArray(), before)
    assert.deepEqual(await app.db.collection('taxPayments').find({ vehicleId: 'veh-bn2290' }).toArray(), payBefore)
    assert.notEqual((await app.db.collection('vehicles').findOne({ _id: 'veh-bn2290' }))?.color, 'green')   // refused before any write
    const ok = await app.inject({ method: 'PATCH', url: '/vehicles/veh-bn2290', headers: { authorization: `Bearer ${access}` }, payload: { color: 'maroon' } })
    assert.equal(ok.statusCode, 200, ok.body)   // ordinary updates still work
  })

  it('runs the connected demo', async () => {
    const access = await login('super@somgov.so')
    const response = await app.inject({ method: 'POST', url: '/demo/run', headers: { authorization: `Bearer ${access}` } })
    assert.equal(response.statusCode, 200, response.body)
    // Steps 10–11 (assistant question and cited answer) moved to archive/government-ai with the RAG module.
    assert.equal(response.json().steps.length, 9)
    assert.equal(response.json().steps[3].title, 'Tax and licence')
  })
})
