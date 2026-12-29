import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { assertTaxOverrideAllowed, taxOverrideDenial } from './tax-protect'

const base = { demoMode: true, role: 'SUPER_ADMIN', vehicleSource: 'simulated', env: { NODE_ENV: 'development' } }

describe('financial record protection', () => {
  it('allows only demo mode + SUPER_ADMIN + simulated vehicle', () => {
    assert.equal(taxOverrideDenial(base), null)
  })
  it('denies an ordinary (non-demo) server', () => assert.match(String(taxOverrideDenial({ ...base, demoMode: false })), /derived from assessments and payments/))
  it('denies every other role', () => {
    for (const role of ['ADMIN', 'TRAFFIC_USER', 'CHECKPOINT_USER', 'PUBLIC']) assert.ok(taxOverrideDenial({ ...base, role }))
  })
  it('denies non-simulated vehicles', () => {
    for (const vehicleSource of ['live', 'recorded', undefined]) assert.ok(taxOverrideDenial({ ...base, vehicleSource }))
  })
  it('denies production even in demo mode', () => assert.ok(taxOverrideDenial({ ...base, env: { NODE_ENV: 'production' } })))
  it('throws a 403 TAX_STATUS_PROTECTED', () => {
    assert.throws(() => assertTaxOverrideAllowed({ ...base, demoMode: false }), (e: any) => e.status === 403 && e.code === 'TAX_STATUS_PROTECTED')
  })
})
