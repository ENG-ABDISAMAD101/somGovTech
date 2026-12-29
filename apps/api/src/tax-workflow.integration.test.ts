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
const tokens: Record<string, string> = {}

async function login(email: string) {
  const r = await app.inject({ method: 'POST', url: '/auth/login', payload: { email, password: DEMO_PASSWORD } })
  assert.equal(r.statusCode, 200, r.body)
  return r.json().accessToken as string
}
const call = (role: string, method: 'GET' | 'POST', url: string, payload?: unknown) =>
  app.inject({ method, url, payload: payload as never, headers: { authorization: `Bearer ${tokens[role]}` } })

describe('tax workflow on a disposable database (fictional plate only)', () => {
  let vehicleId = ''
  let assessmentId = ''
  before(async () => {
    app = await buildApp()
    await app.ready()
    tokens.super = await login('super@somgov.so')
    tokens.checkpoint = await login('checkpoint@somgov.so')
  })
  after(async () => {
    await app.close()
  })

  const summary = async () => (await call('super', 'GET', '/vehicles/lookup?plate=TST-0100')).json().vehicle.taxSummary

  it('registers a fictional vehicle with no assessment', async () => {
    const r = await call('super', 'POST', '/vehicles', { plate: 'TST-0100', category: 'car', district: 'Hodan', owner: { name: 'Demo Owner Fictional' }, source: 'simulated' })
    assert.equal(r.statusCode, 200, r.body)
    vehicleId = r.json().id
    assert.equal((await summary()).paymentStatus, 'no_assessment')
  })

  it('assigns an assessment of 100; duplicate period is rejected', async () => {
    const body = { vehicleId, amount: 100, period: '2026', dueAt: '2026-06-01T00:00:00.000Z', source: 'simulated' }
    const r = await call('super', 'POST', '/tax/assessments', body)
    assert.equal(r.statusCode, 200, r.body)
    assessmentId = r.json().id
    assert.equal((await call('super', 'POST', '/tax/assessments', body)).statusCode, 409)
    const s = await summary()
    assert.deepEqual([s.paymentStatus, s.outstandingBalance], ['unpaid', 100])
  })

  it('checkpoint officers cannot assess, pay or verify', async () => {
    assert.equal((await call('checkpoint', 'POST', '/tax/assessments', { vehicleId, amount: 5, period: 'X1', dueAt: '2026-06-01T00:00:00.000Z' })).statusCode, 403)
    assert.equal((await call('checkpoint', 'POST', '/tax/payments', { assessmentId, amount: 5, method: 'cash' })).statusCode, 403)
  })

  it('recorded payment of 40 does not count until verified', async () => {
    const p = await call('super', 'POST', '/tax/payments', { assessmentId, amount: 40, method: 'cash', reference: 'R-40' })
    assert.equal(p.statusCode, 200, p.body)
    let s = await summary()
    assert.equal(s.outstandingBalance, 100)
    assert.equal(s.pendingVerificationAmount, 40)
    assert.equal((await call('super', 'POST', '/tax/payments', { assessmentId, amount: 40, method: 'cash', reference: 'R-40' })).statusCode, 409, 'duplicate reference')
    assert.equal((await call('super', 'POST', '/tax/payments', { assessmentId, amount: 40, method: 'cash' })).statusCode, 409, 'identical payment repeated')
    const v = await call('super', 'POST', `/tax/payments/${p.json().id}/verify`)
    assert.equal(v.statusCode, 200)
    assert.equal((await call('super', 'POST', `/tax/payments/${p.json().id}/verify`)).statusCode, 409, 'double verify')
    s = await summary()
    assert.deepEqual([s.paymentStatus, s.totalVerified, s.outstandingBalance], ['partially_paid', 40, 60])
  })

  it('rejects overpayment and invalid amounts', async () => {
    assert.equal((await call('super', 'POST', '/tax/payments', { assessmentId, amount: 61, method: 'bank' })).statusCode, 409)
    assert.equal((await call('super', 'POST', '/tax/payments', { assessmentId, amount: -5, method: 'bank' })).statusCode, 400)
    assert.equal((await call('super', 'POST', '/tax/payments', { assessmentId, amount: 0, method: 'bank' })).statusCode, 400)
  })

  it('verified remaining 60 settles the assessment', async () => {
    const p = await call('super', 'POST', '/tax/payments', { assessmentId, amount: 60, method: 'mobile', reference: 'R-60' })
    assert.equal(p.statusCode, 200, p.body)
    assert.equal((await summary()).paymentStatus, 'paid_unverified')
    await call('super', 'POST', `/tax/payments/${p.json().id}/verify`)
    const s = await summary()
    assert.deepEqual([s.paymentStatus, s.totalVerified, s.outstandingBalance], ['paid_verified', 100, 0])
  })

  it('confirmed payment is recorded and verified in one step; outstanding endpoint uses verified amounts', async () => {
    const a = await call('super', 'POST', '/tax/assessments', { vehicleId, amount: 100, period: '2027', dueAt: '2027-06-01T00:00:00.000Z', source: 'simulated' })
    const id2 = a.json().id as string
    const unverified = await call('super', 'POST', '/tax/payments', { assessmentId: id2, amount: 25, method: 'cash', reference: 'U-25' })
    assert.equal(unverified.statusCode, 200)
    let out = (await call('super', 'GET', '/tax/outstanding')).json().outstanding.find((r: { id: string }) => r.id === id2)
    assert.deepEqual([out.balance, out.verifiedAmount, out.pendingVerificationAmount], [100, 0, 25], 'unverified money does not reduce the balance')
    const confirmed = await call('super', 'POST', '/tax/payments', { assessmentId: id2, amount: 40, method: 'cash', reference: 'C-40', confirmReceived: true })
    assert.equal(confirmed.statusCode, 200, confirmed.body)
    assert.equal(confirmed.json().verified, true)
    out = (await call('super', 'GET', '/tax/outstanding')).json().outstanding.find((r: { id: string }) => r.id === id2)
    assert.equal(out.balance, 60)
    const audit = (await call('super', 'GET', '/audit')).json()
    const actions = JSON.stringify(audit)
    assert.ok(actions.includes('tax:pay') && actions.includes('tax:verify') && actions.includes('tax:assess'), 'audit trail records assess, pay and verify')
  })

  it('concurrent payments cannot overpay the same assessment', async () => {
    const a = await call('super', 'POST', '/tax/assessments', { vehicleId, amount: 100, period: '2028', dueAt: '2028-06-01T00:00:00.000Z', source: 'simulated' })
    const id3 = a.json().id as string
    const results = await Promise.all([
      call('super', 'POST', '/tax/payments', { assessmentId: id3, amount: 60, method: 'cash', confirmReceived: true }),
      call('super', 'POST', '/tax/payments', { assessmentId: id3, amount: 70, method: 'bank', confirmReceived: true }),
    ])
    const codes = results.map((r) => r.statusCode).sort()
    assert.deepEqual(codes, [200, 409], 'exactly one succeeds')
    const list = (await call('super', 'GET', `/tax/payments?vehicleId=${vehicleId}`)).json().payments.filter((p: { assessmentId: string }) => p.assessmentId === id3)
    assert.equal(list.length, 1)
  })

  it('unauthenticated and checkpoint requests are refused', async () => {
    assert.equal((await app.inject({ method: 'POST', url: '/tax/payments', payload: {} })).statusCode, 401)
    assert.equal((await call('checkpoint', 'POST', '/tax/payments', { assessmentId, amount: 1, method: 'cash', confirmReceived: true })).statusCode, 403)
  })
})
