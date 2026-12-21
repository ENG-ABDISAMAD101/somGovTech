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
        source: 'simulated',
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

  it('keeps plates off the public traffic feed', async () => {
    const response = await app.inject({ method: 'GET', url: '/public/traffic' })
    assert.equal(response.statusCode, 200)
    assert.equal(response.body.includes('MGD'), false)
    assert.equal(response.body.includes('Amina'), false)
  })

  it('answers a Somali finance question from finance only', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/public/chat',
      payload: { message: 'Waa maxay muddada canshuurta baabuurka?', ministryId: 'min-finance' },
    })
    const body = response.json()
    assert.equal(response.statusCode, 200, response.body)
    assert.match(body.text, /12 bilood/)
    assert.equal(body.text.includes('caafimaadka'), false)
    assert.equal(body.citations[0].ministryId, 'min-finance')
  })

  it('requires WhatsApp identity verification before a tax record', async () => {
    const first = await app.inject({
      method: 'POST',
      url: '/whatsapp/inbound',
      headers: { authorization: `Bearer ${await login('super@somgov.so')}` },
      payload: { from: '252611199001', body: 'What is the tax status of MGD4821?' },
    })
    assert.equal(first.statusCode, 200, first.body)
    assert.equal(first.json().reply.includes('GREEN'), false)
    const second = await app.inject({
      method: 'POST',
      url: '/whatsapp/inbound',
      headers: { authorization: `Bearer ${await login('super@somgov.so')}` },
      payload: { from: '252611199001', body: '482199' },
    })
    assert.match(second.json().reply, /GREEN/)
  })

  it('runs the connected demo', async () => {
    const access = await login('super@somgov.so')
    const response = await app.inject({ method: 'POST', url: '/demo/run', headers: { authorization: `Bearer ${access}` } })
    assert.equal(response.statusCode, 200, response.body)
    assert.equal(response.json().steps.length, 11)
    assert.match(response.json().steps[10].detail, /12 bilood/)
  })
})
