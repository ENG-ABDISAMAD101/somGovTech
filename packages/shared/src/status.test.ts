import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { deriveLicenseStatus, deriveTaxStatus, forecastSeries } from './status'

describe('tax and license stay separate', () => {
  const now = new Date('2026-06-01T00:00:00.000Z')

  it('marks paid and verified green, unpaid red, unverified gray', () => {
    assert.equal(deriveTaxStatus([]), 'GRAY')
    assert.equal(deriveTaxStatus([{ amount: 100, amountPaid: 40, verifiedAmount: 40 }]), 'RED')
    assert.equal(deriveTaxStatus([{ amount: 100, amountPaid: 100, verifiedAmount: 0 }]), 'GRAY')
    assert.equal(deriveTaxStatus([{ amount: 100, amountPaid: 100, verifiedAmount: 100 }]), 'GREEN')
  })

  it('allows a paid vehicle to carry an expired license', () => {
    const tax = deriveTaxStatus([{ amount: 80, amountPaid: 80, verifiedAmount: 80 }])
    const license = deriveLicenseStatus(
      { status: 'valid', expiresAt: '2026-05-01T00:00:00.000Z' },
      now,
    )
    assert.equal(tax, 'GREEN')
    assert.equal(license, 'expired')
  })

  it('does not guess a missing license', () => {
    assert.equal(deriveLicenseStatus(null, now), 'unknown')
    assert.equal(deriveLicenseStatus({ expiresAt: null }, now), 'unknown')
  })
})

describe('forecasts', () => {
  it('never presents a forecast as a guarantee', () => {
    const points = forecastSeries([0.2, 0.3, 0.35, 0.4])
    assert.deepEqual(
      points.map((point) => point.horizonMinutes),
      [15, 30, 60],
    )
    for (const point of points) {
      assert.equal(point.guaranteed, false)
      assert.ok(point.confidence < 1)
      assert.match(point.note, /Not a guarantee/)
    }
  })
})
