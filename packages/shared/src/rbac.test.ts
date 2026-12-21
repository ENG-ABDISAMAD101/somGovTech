import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { hasPermission, withinScope, type AuthUser, type Permission, type Role } from './rbac'

function user(role: Role, extra: Partial<AuthUser> = {}): AuthUser {
  return {
    id: role,
    name: role,
    email: `${role}@somgov.so`,
    role,
    districts: [],
    checkpointIds: [],
    ministryIds: [],
    ...extra,
  }
}

const cases: Array<[Role, Permission, boolean]> = [
  ['PUBLIC', 'vehicle:read', false],
  ['PUBLIC', 'tax:read', false],
  ['PUBLIC', 'camera:view', false],
  ['PUBLIC', 'owner:read', false],
  ['PUBLIC', 'assistant:use', true],
  ['PUBLIC', 'traffic:read', true],
  ['CHECKPOINT_USER', 'user:manage', false],
  ['CHECKPOINT_USER', 'tax:write', false],
  ['CHECKPOINT_USER', 'tax:read', true],
  ['CHECKPOINT_USER', 'inspection:write', true],
  ['CHECKPOINT_USER', 'system:manage', false],
  ['TRAFFIC_USER', 'tax:read', false],
  ['TRAFFIC_USER', 'owner:read', false],
  ['TRAFFIC_USER', 'detection:read', true],
  ['TRAFFIC_USER', 'traffic:operate', true],
  ['TRAFFIC_USER', 'document:write', false],
  ['ADMIN', 'vehicle:write', true],
  ['ADMIN', 'system:manage', false],
  ['ADMIN', 'audit:read', true],
  ['SUPER_ADMIN', 'system:manage', true],
]

describe('role matrix', () => {
  for (const [role, permission, allowed] of cases) {
    it(`${role} ${allowed ? 'can' : 'cannot'} ${permission}`, () => {
      assert.equal(hasPermission(role, permission), allowed)
    })
  }
})

describe('data scope', () => {
  it('keeps a traffic officer inside assigned districts', () => {
    const officer = user('TRAFFIC_USER', { districts: ['Hodan', 'Wadajir'] })
    assert.equal(withinScope(officer, { district: 'Hodan' }), true)
    assert.equal(withinScope(officer, { district: 'Hamar Weyne' }), false)
  })

  it('keeps a checkpoint officer on assigned checkpoints', () => {
    const officer = user('CHECKPOINT_USER', { checkpointIds: ['cp-km4'] })
    assert.equal(withinScope(officer, { checkpointId: 'cp-km4' }), true)
    assert.equal(withinScope(officer, { checkpointId: 'cp-airport' }), false)
  })

  it('lets admins cross districts', () => {
    assert.equal(withinScope(user('ADMIN'), { district: 'Karan', checkpointId: 'cp-x' }), true)
  })
})
