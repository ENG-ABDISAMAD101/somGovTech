import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { deriveLicenseStatus, deriveTaxStatus, summarizeTax } from './status'

const NOW = new Date('2026-12-28T12:00:00.000Z')
const row = (amount: number, amountPaid: number, verifiedAmount: number, dueAt: string | null, id = 'a') => ({ id, amount, amountPaid, verifiedAmount, dueAt })

describe('tax payment and deadline summary', () => {
  it('fully paid and verified: GREEN, paid_verified, nothing outstanding or overdue', () => {
    const s = summarizeTax([row(100, 100, 100, '2026-01-01T00:00:00.000Z')], NOW)
    assert.equal(s.taxStatus, 'GREEN')
    assert.equal(s.paymentStatus, 'paid_verified')
    assert.equal(s.outstandingBalance, 0)
    assert.equal(s.overdueCount, 0)
    assert.equal(s.assessments[0].dueState, 'settled')
  })
  it('partial payment: RED, partially_paid, balance reported', () => {
    const s = summarizeTax([row(340, 40, 40, '2027-01-01T00:00:00.000Z')], NOW)
    assert.deepEqual([s.taxStatus, s.paymentStatus, s.outstandingBalance, s.totalPaid], ['RED', 'partially_paid', 300, 40])
  })
  it('unpaid before its due date is RED but not overdue ("unpaid" is not "expired")', () => {
    const s = summarizeTax([row(100, 0, 0, '2026-12-29T00:00:00.000Z')], NOW)
    assert.equal(s.taxStatus, 'RED')
    assert.equal(s.paymentStatus, 'unpaid')
    assert.equal(s.assessments[0].dueState, 'not_yet_due')
    assert.equal(s.overdueCount, 0)
    assert.equal(s.nextDueAt, '2026-12-29T00:00:00.000Z')
  })
  it('unpaid after its due date is overdue with the overdue amount', () => {
    const s = summarizeTax([row(200, 50, 50, '2026-06-01T00:00:00.000Z')], NOW)
    assert.deepEqual([s.overdueCount, s.overdueAmount, s.assessments[0].dueState], [1, 150, 'overdue'])
  })
  it('paid but unverified: GRAY (legacy), paid_unverified, pending verification reported; outstanding counts verified payments only', () => {
    const s = summarizeTax([row(120, 120, 0, '2026-11-15T00:00:00.000Z')], NOW)
    assert.equal(s.taxStatus, 'GRAY')
    assert.equal(s.paymentStatus, 'paid_unverified')
    assert.deepEqual([s.pendingVerificationAmount, s.pendingVerificationCount, s.outstandingBalance, s.overdueCount], [120, 1, 120, 0])
  })
  it('no assessment: GRAY, no_assessment, missingAssessment, nothing overdue', () => {
    const s = summarizeTax([], NOW)
    assert.deepEqual([s.taxStatus, s.paymentStatus, s.missingAssessment, s.overdueCount, s.nextDueAt], ['GRAY', 'no_assessment', true, 0, null])
  })
  it('multiple assessments are rolled up and judged individually', () => {
    const s = summarizeTax([row(100, 100, 100, '2025-01-01T00:00:00.000Z', '2025'), row(100, 0, 0, '2026-01-01T00:00:00.000Z', '2026'), row(100, 0, 0, '2027-01-01T00:00:00.000Z', '2027')], NOW)
    assert.equal(s.taxStatus, 'RED')
    assert.equal(s.paymentStatus, 'partially_paid')
    assert.deepEqual([s.assessmentCount, s.outstandingBalance, s.overdueCount, s.overdueAmount], [3, 200, 1, 100])
    assert.equal(s.nextDueAt, '2026-01-01T00:00:00.000Z')
    assert.deepEqual(s.assessments.map((a) => a.dueState), ['settled', 'overdue', 'not_yet_due'])
  })
  it('exact due-date boundary is not overdue; one millisecond later is', () => {
    const at = summarizeTax([row(100, 0, 0, NOW.toISOString())], NOW)
    assert.equal(at.assessments[0].dueState, 'not_yet_due')
    const after = summarizeTax([row(100, 0, 0, NOW.toISOString())], new Date(NOW.getTime() + 1))
    assert.equal(after.assessments[0].dueState, 'overdue')
  })
  it('an unreadable due date is reported as unknown, never overdue', () => {
    const s = summarizeTax([row(100, 0, 0, 'garbage'), row(100, 0, 0, null, 'b')], NOW)
    assert.deepEqual(s.assessments.map((a) => a.dueState), ['due_date_unknown', 'due_date_unknown'])
    assert.equal(s.overdueCount, 0)
  })
  it('legacy taxStatus is exactly deriveTaxStatus for every fixture', () => {
    for (const rows of [[], [row(100, 100, 100, null)], [row(100, 50, 50, null)], [row(100, 100, 0, null)], [row(100, 100, 100, null), row(5, 0, 0, null, 'b')]]) {
      assert.equal(summarizeTax(rows, NOW).taxStatus, deriveTaxStatus(rows))
    }
  })
  it('licence expiry is independent of tax summary', () => {
    const paid = summarizeTax([row(100, 100, 100, null)], NOW)
    assert.equal(paid.taxStatus, 'GREEN')
    assert.equal(deriveLicenseStatus({ status: 'valid', expiresAt: '2026-01-01T00:00:00.000Z' }, NOW), 'expired')
    const unpaid = summarizeTax([row(100, 0, 0, '2099-01-01T00:00:00.000Z')], NOW)
    assert.equal(unpaid.taxStatus, 'RED')
    assert.equal(deriveLicenseStatus({ status: 'valid', expiresAt: '2099-01-01T00:00:00.000Z' }, NOW), 'valid')
  })
  it('carries a notice that payment is not legal validity', () => {
    assert.match(summarizeTax([], NOW).notice, /Paid does not mean legally valid, unpaid does not mean expired/)
  })
})
