/**
 * Guards for the shared Atlas demo database. Pure functions: no network, no database.
 * Nothing here ever returns or logs a password or a full connection string.
 */
export const CLOUD_DB_NAME = 'somgov_demo_shared'
export const CLOUD_CONFIRM_VALUE = CLOUD_DB_NAME

export interface MongoTarget {
  protocol: string
  host: string
  dbName: string
  srv: boolean
  local: boolean
}

export function parseMongoTarget(url: string | undefined): MongoTarget | null {
  if (!url) return null
  const m = /^(mongodb(?:\+srv)?):\/\/(?:[^@/]*@)?([^/?]+)(?:\/([^?]*))?(?:\?.*)?$/.exec(url.trim())
  if (!m) return null
  const host = m[2].toLowerCase()
  const bare = host.replace(/:\d+$/, '')
  return {
    protocol: m[1],
    host,
    dbName: decodeURIComponent(m[3] ?? ''),
    srv: m[1] === 'mongodb+srv',
    local: ['localhost', '127.0.0.1', '[::1]', '::1'].includes(bare),
  }
}

/** Safe to print: host and database name only. */
export const sanitizeTarget = (t: MongoTarget | null) => (t ? `${t.protocol}://${t.host}/${t.dbName || '(no database name)'}` : '(unparseable connection target)')

/** Remote (non-local) servers are the shared cloud database: startup must fail, never fall back to a local one. */
export const isRemoteTarget = (url: string | undefined) => {
  const t = parseMongoTarget(url)
  return Boolean(t && !t.local)
}

export class CloudSeedRefusal extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CloudSeedRefusal'
  }
}

export function passwordProblem(password: string | undefined, publicDemoPassword: string): string | null {
  if (!password) return 'SOMGOV_SEED_PASSWORD is required (a private password for the seeded accounts).'
  if (password.length < 14) return 'SOMGOV_SEED_PASSWORD must be at least 14 characters.'
  const lower = password.toLowerCase()
  if (lower === publicDemoPassword.toLowerCase() || lower.includes(publicDemoPassword.toLowerCase())) return 'SOMGOV_SEED_PASSWORD must not be (or contain) the public demo password.'
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length
  if (classes < 3) return 'SOMGOV_SEED_PASSWORD must mix at least three of: lower case, upper case, digits, symbols.'
  return null
}

/** Throws CloudSeedRefusal with a plain reason. Returns the sanitized target when everything is acceptable. */
export function assertCloudSeedAllowed(input: {
  env: Record<string, string | undefined>
  argv: string[]
  publicDemoPassword: string
}): { target: MongoTarget; display: string } {
  const { env, argv } = input
  const bad = argv.filter((a) => a.startsWith('-'))
  if (bad.length) throw new CloudSeedRefusal(`Unsupported option(s): ${bad.join(' ')}. This command has no force, reset, drop or reseed options.`)
  if (argv.length) throw new CloudSeedRefusal('This command takes no arguments.')
  if (env.NODE_ENV === 'test' || env.SOMGOV_DEMO === 'true') throw new CloudSeedRefusal('Refusing to run in test or local demo mode.')
  if (!env.MONGO_URL) throw new CloudSeedRefusal('MONGO_URL is required. There is no default database.')
  const target = parseMongoTarget(env.MONGO_URL)
  if (!target) throw new CloudSeedRefusal('MONGO_URL could not be parsed.')
  if (target.local) throw new CloudSeedRefusal('MONGO_URL points at a local server. This command only initializes the shared Atlas database.')
  if (!target.srv || !target.host.endsWith('.mongodb.net')) throw new CloudSeedRefusal('MONGO_URL must be a mongodb+srv:// Atlas address (*.mongodb.net).')
  if (env.ATLAS_EXPECTED_HOST && env.ATLAS_EXPECTED_HOST.toLowerCase() !== target.host) throw new CloudSeedRefusal('MONGO_URL host does not match ATLAS_EXPECTED_HOST.')
  if (!target.dbName) throw new CloudSeedRefusal(`MONGO_URL must name the database explicitly (/${CLOUD_DB_NAME}).`)
  if (target.dbName !== CLOUD_DB_NAME) throw new CloudSeedRefusal(`Database name must be exactly "${CLOUD_DB_NAME}" (got "${target.dbName}").`)
  if (env.SOMGOV_CLOUD_SEED_CONFIRM !== CLOUD_CONFIRM_VALUE) throw new CloudSeedRefusal(`Set SOMGOV_CLOUD_SEED_CONFIRM=${CLOUD_CONFIRM_VALUE} to authorize one-time initialization.`)
  const problem = passwordProblem(env.SOMGOV_SEED_PASSWORD, input.publicDemoPassword)
  if (problem) throw new CloudSeedRefusal(problem)
  return { target, display: sanitizeTarget(target) }
}
