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

type Cp = { id: string; cameraIds: string[]; allowCameraSharing?: boolean }

describe('checkpoint assignments (backend enforcement)', () => {
  let admin: string
  let officer: string
  let own: Cp
  let other: Cp
  let ownCamera: string
  let otherCamera: string
  const original: Record<string, { cameraIds: string[]; allowCameraSharing: boolean }> = {}

  before(async () => {
    app = await buildApp()
    admin = await token('admin@somgov.so')
    officer = await token('checkpoint@somgov.so')

    const list = await app.inject({ method: 'GET', url: '/checkpoints', headers: auth(admin) })
    const checkpoints = (list.json().checkpoints as Array<{ id: string; cameraIds?: string[]; allowCameraSharing?: boolean }>).map(
      (c) => ({ id: c.id, cameraIds: c.cameraIds ?? [], allowCameraSharing: Boolean(c.allowCameraSharing) }),
    )
    const mine = checkpoints.find((c) => c.id === 'cp-km4')
    assert.ok(mine, 'seeded cp-km4 is required')
    own = mine
    other = checkpoints.find((c) => c.id !== own.id) as Cp
    assert.ok(other, 'a second checkpoint is required')

    const cams = (await app.inject({ method: 'GET', url: '/cameras', headers: auth(admin) })).json().cameras as Array<{ id: string }>
    ownCamera = cams[0]?.id
    otherCamera = cams[1]?.id
    assert.ok(ownCamera && otherCamera, 'two seeded cameras are required')

    for (const c of checkpoints) original[c.id] = { cameraIds: c.cameraIds, allowCameraSharing: c.allowCameraSharing ?? false }
    // Make the test self-contained: own gets ownCamera, other gets otherCamera.
    await app.inject({ method: 'PATCH', url: `/checkpoints/${own.id}`, headers: auth(admin), payload: { cameraIds: [ownCamera] } })
    await app.inject({ method: 'PATCH', url: `/checkpoints/${other.id}`, headers: auth(admin), payload: { cameraIds: [otherCamera] } })
  })

  after(async () => {
    for (const [id, state] of Object.entries(original)) {
      await app.inject({ method: 'PATCH', url: `/checkpoints/${id}`, headers: auth(admin), payload: state })
    }
    await app.close()
  })

  it('blocks a camera already on another checkpoint (409)', async () => {
    const response = await app.inject({
      method: 'PATCH',
      url: `/checkpoints/${other.id}`,
      headers: auth(admin),
      payload: { cameraIds: [otherCamera, ownCamera] },
    })
    assert.equal(response.statusCode, 409, response.body)
  })

  it('blocks camera sharing unless both checkpoints enable it', async () => {
    const response = await app.inject({
      method: 'PATCH',
      url: `/checkpoints/${other.id}`,
      headers: auth(admin),
      payload: { cameraIds: [otherCamera, ownCamera], allowCameraSharing: true },
    })
    assert.equal(response.statusCode, 409, response.body)
  })

  it('lets a checkpoint user read traffic events for their own camera only', async () => {
    const own200 = await app.inject({ method: 'GET', url: `/cameras/${ownCamera}/traffic-events`, headers: auth(officer) })
    assert.equal(own200.statusCode, 200, own200.body)
    assert.ok(Array.isArray(own200.json().events))

    const denied = await app.inject({ method: 'GET', url: `/cameras/${otherCamera}/traffic-events`, headers: auth(officer) })
    assert.equal(denied.statusCode, 403, denied.body)
  })

  it('rejects checkpoint assignment of a non-checkpoint user (400)', async () => {
    const response = await app.inject({
      method: 'PATCH',
      url: `/checkpoints/${other.id}/users`,
      headers: auth(admin),
      payload: { userIds: ['user-traffic'] },
    })
    assert.equal(response.statusCode, 400, response.body)
  })

  it('admin assigns a checkpoint user, and the user gains access immediately', async () => {
    const before = await app.inject({ method: 'GET', url: `/checkpoints/${other.id}/workspace`, headers: auth(officer) })
    assert.equal(before.statusCode, 403, before.body)

    const assign = await app.inject({
      method: 'PATCH',
      url: `/checkpoints/${other.id}/users`,
      headers: auth(admin),
      payload: { userIds: ['user-checkpoint'] },
    })
    assert.equal(assign.statusCode, 200, assign.body)

    const after1 = await app.inject({ method: 'GET', url: `/checkpoints/${other.id}/workspace`, headers: auth(officer) })
    assert.equal(after1.statusCode, 200, after1.body)
    const readable = await app.inject({ method: 'GET', url: `/cameras/${otherCamera}/traffic-events`, headers: auth(officer) })
    assert.equal(readable.statusCode, 200, readable.body)

    // remove again: access is revoked immediately
    await app.inject({ method: 'PATCH', url: `/checkpoints/${other.id}/users`, headers: auth(admin), payload: { userIds: [] } })
    const revoked = await app.inject({ method: 'GET', url: `/checkpoints/${other.id}/workspace`, headers: auth(officer) })
    assert.equal(revoked.statusCode, 403, revoked.body)
  })
})
