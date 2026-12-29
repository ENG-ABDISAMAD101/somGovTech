/**
 * Local demo entry (`pnpm --filter @somgov/api demo`).
 * Runs the normal API on an isolated, disposable database seeded with FICTIONAL records only.
 * No real government data, camera or outbound messaging is involved.
 */
process.env.SOMGOV_DEMO = 'true'
if (process.env.NODE_ENV === 'production') throw new Error('Demo mode cannot run in production')
process.env.NODE_ENV = process.env.NODE_ENV || 'development'
process.env.CV_INGEST_TOKEN = process.env.CV_INGEST_TOKEN || 'dev-cv-ingest-token'
await import('./index')

export {}
