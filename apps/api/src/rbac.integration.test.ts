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

async function token(email: string) {
  const response = await app.inject({ method: 'POST', url: '/auth/login', payload: { email, password: DEMO_PASSWORD } })
  assert.equal(response.statusCode, 200, response.body)
  return response.json().accessToken as string
}

function auth(access: string) {
  return { authorization: `Bearer ${access}` }
}

describe('RBAC endpoint matrix', () => {
  before(async () => {
    app = await buildApp()
  })
  after(async () => {
    await app.close()
  })

  it('blocks each role from forbidden endpoints', async () => {
    const superToken = await token('super@somgov.so')
    const admin = await token('admin@somgov.so')
    const traffic = await token('traffic@somgov.so')
    const checkpoint = await token('checkpoint@somgov.so')
    const visitor = await token('public@somgov.so')

    const checks: Array<[string, string, number]> = [
      [visitor, '/vehicles', 403],
      [visitor, '/users', 403],
      [visitor, '/cameras', 403],
      [visitor, '/tax/payments', 403],
      [checkpoint, '/users', 403],
      [checkpoint, '/system/settings', 403],
      [traffic, '/tax/payments', 403],
      [traffic, '/users', 403],
      [admin, '/system/settings', 200],
      [superToken, '/users', 200],
    ]
    for (const [access, url, status] of checks) {
      const response = await app.inject({ method: 'GET', url, headers: auth(access) })
      assert.equal(response.statusCode, status, `${url} -> ${response.statusCode} ${response.body}`)
    }
  })

  it('limits one-page officers to the calls their page needs', async () => {
    const checks: Array<[string, string, number]> = [
      ['traffic@somgov.so', '/vision/processed', 200],
      ['traffic@somgov.so', '/cameras', 403],
      ['traffic@somgov.so', '/vehicles', 403],
      ['traffic@somgov.so', '/checkpoints', 403],
      ['checkpoint@somgov.so', '/checkpoints', 200],
      ['checkpoint@somgov.so', '/vehicles', 403],
      ['checkpoint@somgov.so', '/vision/processed', 403],
    ]
    for (const [email, url, status] of checks) {
      const response = await app.inject({ method: 'GET', url, headers: auth(await token(email)) })
      assert.equal(response.statusCode, status, `${email} ${url} -> ${response.statusCode}`)
    }
  })
})
