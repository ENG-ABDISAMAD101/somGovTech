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
