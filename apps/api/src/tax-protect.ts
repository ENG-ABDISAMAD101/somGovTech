import { HttpError } from './http'

/**
 * Financial-record protection. Tax status is DERIVED from assessments and payments; an ordinary vehicle
 * update must never rewrite those records just to force a status.
 *
 * The only exception is an explicitly isolated demo mechanism: local demo mode (SOMGOV_DEMO=true, never
 * production, never connected to a configured database), a SUPER_ADMIN, and a vehicle that is itself a
 * fictional `simulated` record. It is audited with a snapshot of what was replaced.
 */
export interface OverrideContext {
  demoMode: boolean
  role: string
  vehicleSource: unknown
  env?: Record<string, string | undefined>
}

export function taxOverrideDenial(ctx: OverrideContext): string | null {
  const env = ctx.env ?? process.env
  if (env.NODE_ENV === 'production') return 'Tax records cannot be overwritten in production.'
  if (!ctx.demoMode) return 'Tax status is derived from assessments and payments. Record an assessment or payment instead of setting a status.'
  if (ctx.role !== 'SUPER_ADMIN') return 'Only a super administrator may use the demo tax override.'
  if (ctx.vehicleSource !== 'simulated') return 'The demo tax override only applies to fictional (simulated) vehicles.'
  return null
}

export function assertTaxOverrideAllowed(ctx: OverrideContext): void {
  const denial = taxOverrideDenial(ctx)
  if (denial) throw new HttpError(403, denial, 'TAX_STATUS_PROTECTED')
}
