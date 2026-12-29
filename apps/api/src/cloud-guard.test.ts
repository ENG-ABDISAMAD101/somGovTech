import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { describe, it } from 'node:test'
import { assertCloudSeedAllowed, CloudSeedRefusal, isRemoteTarget, parseMongoTarget, passwordProblem, sanitizeTarget } from './cloud-guard'
import { DEMO_PASSWORD } from './seed'

// Mocked configuration only: no connection is ever opened. The host and password below are placeholders.
const GOOD_URL = 'mongodb+srv://placeholder-user:placeholder-pass@cluster0.example1.mongodb.net/somgov_demo_shared?retryWrites=true&w=majority'
const PRIVATE_PW = 'Zx9!private-seed-pw'
const env = (over: Record<string, string | undefined> = {}) => ({ MONGO_URL: GOOD_URL, SOMGOV_CLOUD_SEED_CONFIRM: 'somgov_demo_shared', SOMGOV_SEED_PASSWORD: PRIVATE_PW, ...over })
const run = (e: Record<string, string | undefined>, argv: string[] = []) => assertCloudSeedAllowed({ env: e, argv, publicDemoPassword: DEMO_PASSWORD })
const refused = (e: Record<string, string | undefined>, re: RegExp, argv: string[] = []) =>
  assert.throws(() => run(e, argv), (err: unknown) => err instanceof CloudSeedRefusal && re.test(err.message))

describe('guarded cloud seed configuration', () => {
  it('accepts the exact Atlas target with explicit authorization and a private password', () => {
    const ok = run(env())
    assert.equal(ok.target.dbName, 'somgov_demo_shared')
    assert.equal(ok.display, 'mongodb+srv://cluster0.example1.mongodb.net/somgov_demo_shared')
  })
  it('never exposes credentials in what it prints', () => {
    const shown = run(env()).display
    assert.ok(!shown.includes('placeholder-pass') && !shown.includes('placeholder-user') && !shown.includes(PRIVATE_PW))
    assert.ok(!sanitizeTarget(parseMongoTarget(GOOD_URL)).includes('@'))
  })
  it('rejects a missing MONGO_URL (no default database)', () => refused(env({ MONGO_URL: undefined }), /MONGO_URL is required/))
  it('rejects a missing or wrong database name', () => {
    refused(env({ MONGO_URL: 'mongodb+srv://u:p@c.example1.mongodb.net/?retryWrites=true' }), /name the database/)
    refused(env({ MONGO_URL: 'mongodb+srv://u:p@c.example1.mongodb.net' }), /name the database/)
    refused(env({ MONGO_URL: 'mongodb+srv://u:p@c.example1.mongodb.net/somgov' }), /exactly "somgov_demo_shared"/)
    refused(env({ MONGO_URL: 'mongodb+srv://u:p@c.example1.mongodb.net/somgov_demo_shared2' }), /exactly/)
  })
  it('rejects unexpected targets (local, non-SRV, non-Atlas, pinned-host mismatch)', () => {
    refused(env({ MONGO_URL: 'mongodb://localhost:27017/somgov_demo_shared' }), /local server/)
    refused(env({ MONGO_URL: 'mongodb://203.0.113.9:27017/somgov_demo_shared' }), /mongodb\+srv/)
    refused(env({ MONGO_URL: 'mongodb+srv://u:p@evil.example.com/somgov_demo_shared' }), /Atlas/)
    refused(env({ ATLAS_EXPECTED_HOST: 'other.example2.mongodb.net' }), /ATLAS_EXPECTED_HOST/)
    assert.doesNotThrow(() => run(env({ ATLAS_EXPECTED_HOST: 'cluster0.example1.mongodb.net' })))
  })
  it('requires explicit initialization authorization', () => {
    refused(env({ SOMGOV_CLOUD_SEED_CONFIRM: undefined }), /SOMGOV_CLOUD_SEED_CONFIRM/)
    refused(env({ SOMGOV_CLOUD_SEED_CONFIRM: 'yes' }), /SOMGOV_CLOUD_SEED_CONFIRM/)
  })
  it('rejects the public demo password and weak passwords', () => {
    refused(env({ SOMGOV_SEED_PASSWORD: DEMO_PASSWORD }), /public demo password/)
    refused(env({ SOMGOV_SEED_PASSWORD: DEMO_PASSWORD.toUpperCase() }), /public demo password/)
    refused(env({ SOMGOV_SEED_PASSWORD: `${DEMO_PASSWORD}-extra` }), /public demo password/)
    refused(env({ SOMGOV_SEED_PASSWORD: undefined }), /required/)
    refused(env({ SOMGOV_SEED_PASSWORD: 'short1!A' }), /14 characters/)
    refused(env({ SOMGOV_SEED_PASSWORD: 'alllowercaseonlyletters' }), /three of/)
    assert.equal(passwordProblem(PRIVATE_PW, DEMO_PASSWORD), null)
  })
  it('rejects every destructive or extra option', () => {
    for (const a of ['--force', '--reset', '--drop', '-f', '--reseed', 'force']) refused(env(), /Unsupported|no arguments/, [a])
  })
  it('refuses to run in test or local demo mode', () => {
    refused(env({ NODE_ENV: 'test' }), /test or local demo/)
    refused(env({ SOMGOV_DEMO: 'true' }), /test or local demo/)
  })
  it('treats only remote targets as cloud (no ephemeral fallback for them)', () => {
    assert.equal(isRemoteTarget(GOOD_URL), true)
    assert.equal(isRemoteTarget('mongodb://localhost:27017/somgov'), false)
    assert.equal(isRemoteTarget(undefined), false)
  })
})

describe('secret files are ignored by Git', () => {
  const root = new URL('../../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
  const ignored = (file: string) => spawnSync('git', ['check-ignore', '-q', file], { cwd: root }).status === 0
  it('ignores every .env variant but keeps the template', () => {
    for (const f of ['.env', '.env.local', '.env.production', '.env.atlas', '.env.development.local', 'apps/web/.env.local', 'apps/api/.env', 'apps/api/.env.production']) assert.equal(ignored(f), true, f)
    assert.equal(ignored('.env.example'), false)
  })
})
