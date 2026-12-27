import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Disposable, per-process scratch space for automated tests (NODE_ENV=test only).
 * Each test process gets its own temp folder, its own in-memory MongoDB data dir, a unique database
 * name, and its own object-store folder, so tests never touch repo `data/`, `.env` services or S3.
 */
let root: string | null = null
const runId = randomUUID().slice(0, 8)

export function testRoot() {
  if (!root) {
    root = path.join(os.tmpdir(), `somgov-test-${runId}`)
    mkdirSync(root, { recursive: true })
  }
  return root
}

export function testDbName() {
  return `somgov_test_${runId}`
}

export function removeTestRoot() {
  if (!root) return
  const target = root
  root = null
  // Only ever removes the folder this process created under the OS temp dir.
  if (path.basename(target).startsWith('somgov-test-') && path.dirname(target) === os.tmpdir()) {
    rmSync(target, { recursive: true, force: true })
  }
}

/**
 * Explicit local demo mode (SOMGOV_DEMO=true). It never connects to a configured database or S3:
 * it runs an in-memory MongoDB persisted under repo `data/demo/`, seeded with the fictional
 * registry in `seed.ts` and the fictional camera fixture. Every seeded record is labeled `simulated`.
 */
export function isDemoMode() {
  return process.env.SOMGOV_DEMO === 'true' && process.env.NODE_ENV !== 'test'
}

export function demoRoot() {
  const dir = path.join(new URL('../../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), 'data', 'demo')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function assertDemoModeSafe() {
  if (!isDemoMode()) return
  if (process.env.NODE_ENV === 'production') throw new Error('SOMGOV_DEMO cannot run with NODE_ENV=production')
  // Demo mode never reaches a configured database or object store, even if .env defines them.
  for (const key of ['MONGO_URL', 'REDIS_URL', 'S3_ENDPOINT', 'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'OSRM_URL']) {
    if (process.env[key]) console.warn(`SOMGOV_DEMO: ignoring ${key} so demo data stays isolated`)
    delete process.env[key]
  }
  // Computer-vision helpers may only be local processes. A remote address is dropped, so nothing leaves this machine.
  for (const key of ['CV_SERVICE_URL', 'LIVE_CV_URL', 'VISION_STREAM_URL']) {
    const value = process.env[key]
    if (!value) continue
    let host = ''
    try {
      host = new URL(value).hostname
    } catch {
      /* invalid URL is dropped below */
    }
    if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(host)) {
      console.warn(`SOMGOV_DEMO: ignoring non-local ${key}`)
      delete process.env[key]
    }
  }
}
