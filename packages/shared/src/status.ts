export type TaxStatus = 'RED' | 'GREEN' | 'GRAY'
export type LicenseStatus = 'valid' | 'expired' | 'unknown'
export type CongestionLevel = 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED'
export type DataSource = 'simulated' | 'recorded' | 'live'
export type VehicleCategory =
  | 'car'
  | 'motorcycle'
  | 'bajaj'
  | 'taxi'
  | 'pickup'
  | 'minibus'
  | 'bus'
  | 'truck'
  | 'trailer'
  | 'commercial'
  | 'government'
  | 'ambulance'
  | 'other'

export interface TaxRollup {
  amount: number
  amountPaid: number
  verifiedAmount: number
}

export interface LicenseInput {
  status?: string | null
  expiresAt?: string | null
}

export function deriveTaxStatus(rows: TaxRollup[]): TaxStatus {
  if (!rows.length) return 'GRAY'
  if (rows.some((row) => row.amountPaid + 0.001 < row.amount)) return 'RED'
  if (rows.every((row) => row.verifiedAmount + 0.001 >= row.amount)) return 'GREEN'
  return 'GRAY'
}

// ---------------------------------------------------------------------------------------------
// Payment and deadline summary (derived, additive). `deriveTaxStatus` above is unchanged.
//
// What these words mean (administrative records only, not legal conclusions):
//  - payment status: how much of each assessment has been paid / verified.
//  - overdue: an assessment still has an outstanding balance and its `dueAt` is strictly before `now`.
//    A due date exactly equal to `now` is NOT overdue.
// Nothing here says a vehicle's tax or registration is legally valid, expired or enforceable, and no
// tax rate or legal rule is encoded. Licence expiry is separate (deriveLicenseStatus).
// ---------------------------------------------------------------------------------------------

export type AssessmentPaymentStatus = 'unpaid' | 'partially_paid' | 'paid_unverified' | 'paid_verified'
export type PaymentStatus = AssessmentPaymentStatus | 'no_assessment'
export type DueState = 'settled' | 'not_yet_due' | 'overdue' | 'due_date_unknown'

export interface TaxAssessmentInput extends TaxRollup {
  id?: string
  dueAt?: string | null
}

export interface TaxAssessmentSummary {
  id: string | null
  amount: number
  amountPaid: number
  verifiedAmount: number
  balance: number
  pendingVerificationAmount: number
  paymentStatus: AssessmentPaymentStatus
  dueAt: string | null
  dueState: DueState
}

export interface TaxSummary {
  /** Same value as the legacy taxStatus (GREEN / RED / GRAY). */
  taxStatus: TaxStatus
  paymentStatus: PaymentStatus
  missingAssessment: boolean
  assessmentCount: number
  totalAssessed: number
  totalPaid: number
  totalVerified: number
  outstandingBalance: number
  pendingVerificationAmount: number
  pendingVerificationCount: number
  overdueCount: number
  overdueAmount: number
  /** Earliest due date among assessments that still have a balance. */
  nextDueAt: string | null
  assessments: TaxAssessmentSummary[]
  notice: string
}

const EPS = 0.001
const round2 = (n: number) => Math.round(n * 100) / 100

export const TAX_SUMMARY_NOTICE =
  'Administrative payment and due-date records only. Paid does not mean legally valid, unpaid does not mean expired, and this is not a violation or enforcement finding. Licence status is separate.'

export function summarizeAssessment(row: TaxAssessmentInput, now: Date): TaxAssessmentSummary {
  // Only verified payments reduce the outstanding balance. Recorded-but-unverified money is shown separately.
  const verifiedPaid = Math.min(row.verifiedAmount, row.amountPaid)
  const balance = Math.max(0, row.amount - verifiedPaid)
  const recordedFull = row.amountPaid + EPS >= row.amount
  const fullyVerified = verifiedPaid + EPS >= row.amount
  const pending = Math.max(0, Math.min(row.amountPaid, row.amount) - Math.min(verifiedPaid, row.amount))
  const settled = recordedFull
  const paymentStatus: AssessmentPaymentStatus = fullyVerified
    ? 'paid_verified'
    : recordedFull || (verifiedPaid <= EPS && pending > EPS)
      ? 'paid_unverified'
      : verifiedPaid > EPS
        ? 'partially_paid'
        : 'unpaid'
  const due = row.dueAt ? new Date(row.dueAt) : null
  const dueValid = due !== null && !Number.isNaN(due.getTime())
  const dueState: DueState = settled ? 'settled' : !dueValid ? 'due_date_unknown' : due!.getTime() < now.getTime() ? 'overdue' : 'not_yet_due'
  return {
    id: row.id ?? null,
    amount: row.amount,
    amountPaid: row.amountPaid,
    verifiedAmount: verifiedPaid,
    balance: round2(balance),
    pendingVerificationAmount: round2(pending),
    paymentStatus,
    dueAt: dueValid ? due!.toISOString() : null,
    dueState,
  }
}

export function summarizeTax(rows: TaxAssessmentInput[], now: Date = new Date()): TaxSummary {
  const items = rows.map((row) => summarizeAssessment(row, now))
  const sum = (f: (i: TaxAssessmentSummary) => number) => round2(items.reduce((s, i) => s + f(i), 0))
  const open = items.filter((i) => i.paymentStatus === 'unpaid' || i.paymentStatus === 'partially_paid')
  const overdue = items.filter((i) => i.dueState === 'overdue')
  const dueDates = open.map((i) => i.dueAt).filter((d): d is string => Boolean(d)).sort()
  const paymentStatus: PaymentStatus = !items.length
    ? 'no_assessment'
    : open.length
      ? sum((i) => i.amountPaid) <= EPS ? 'unpaid' : 'partially_paid'
      : items.every((i) => i.paymentStatus === 'paid_verified') ? 'paid_verified' : 'paid_unverified'
  return {
    taxStatus: deriveTaxStatus(rows),
    paymentStatus,
    missingAssessment: !items.length,
    assessmentCount: items.length,
    totalAssessed: sum((i) => i.amount),
    totalPaid: sum((i) => i.amountPaid),
    totalVerified: sum((i) => i.verifiedAmount),
    outstandingBalance: sum((i) => i.balance),
    pendingVerificationAmount: sum((i) => i.pendingVerificationAmount),
    pendingVerificationCount: items.filter((i) => i.pendingVerificationAmount > EPS).length,
    overdueCount: overdue.length,
    overdueAmount: round2(overdue.reduce((s, i) => s + i.balance, 0)),
    nextDueAt: dueDates[0] ?? null,
    assessments: items,
    notice: TAX_SUMMARY_NOTICE,
  }
}

export function deriveLicenseStatus(license: LicenseInput | null | undefined, now: Date): LicenseStatus {
  if (!license?.expiresAt) return 'unknown'
  if (license.status === 'suspended') return 'expired'
  const expires = new Date(license.expiresAt)
  if (Number.isNaN(expires.getTime())) return 'unknown'
  return expires.getTime() >= now.getTime() ? 'valid' : 'expired'
}

export function licenseTone(status: LicenseStatus): 'GREEN' | 'YELLOW' | 'GRAY' {
  if (status === 'valid') return 'GREEN'
  if (status === 'expired') return 'YELLOW'
  return 'GRAY'
}

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

export function scoreToLevel(score: number): CongestionLevel {
  if (score < 0.25) return 'GREEN'
  if (score < 0.45) return 'YELLOW'
  if (score < 0.7) return 'ORANGE'
  return 'RED'
}

export function observationFromCounts(counts: Record<string, number>, queueLength: number) {
  const total = Object.values(counts).reduce((sum, value) => sum + value, 0)
  const density = clamp(total / 40, 0, 1)
  const score = density * 0.7 + clamp(queueLength / 30, 0, 1) * 0.3
  return { total, density, queueLength, score, congestion: scoreToLevel(score) }
}

export interface ForecastPoint {
  horizonMinutes: number
  score: number
  level: CongestionLevel
  confidence: number
  guaranteed: false
  note: string
}

export function forecastSeries(values: number[], horizons = [15, 30, 60]): ForecastPoint[] {
  const note = 'Estimate from recent observations. Not a guarantee.'
  if (values.length < 2) {
    const score = clamp(values[0] ?? 0, 0, 1)
    return horizons.map((horizonMinutes) => ({
      horizonMinutes,
      score,
      level: scoreToLevel(score),
      confidence: 0.2,
      guaranteed: false,
      note: 'Too little history for a stable estimate. Not a guarantee.',
    }))
  }
  const n = values.length
  let sumX = 0
  let sumY = 0
  let sumXY = 0
  let sumXX = 0
  for (let i = 0; i < n; i++) {
    sumX += i
    sumY += values[i]
    sumXY += i * values[i]
    sumXX += i * i
  }
  const denom = n * sumXX - sumX * sumX
  const slope = denom === 0 ? 0 : (n * sumXY - sumX * sumY) / denom
  const intercept = (sumY - slope * sumX) / n
  const mean = sumY / n
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / n
  return horizons.map((horizonMinutes) => {
    const steps = horizonMinutes / 15
    const score = clamp(intercept + slope * (n - 1 + steps), 0, 1)
    const confidence = clamp(0.85 - variance * 2 - steps * 0.12, 0.15, 0.9)
    return { horizonMinutes, score, level: scoreToLevel(score), confidence, guaranteed: false, note }
  })
}
