import { MongoClient } from 'mongodb'
import { assertCloudSeedAllowed, CloudSeedRefusal } from './cloud-guard'
import { initializeCloudDemo } from './cloud-seed'
import { loadRootEnv } from './http'
import { DEMO_PASSWORD } from './seed'

/**
 * `pnpm seed:cloud` - one-time, non-destructive initialization of the shared Atlas demo database.
 * Needs MONGO_URL (mongodb+srv://.../somgov_demo_shared), SOMGOV_CLOUD_SEED_CONFIRM=somgov_demo_shared and
 * SOMGOV_SEED_PASSWORD (private, strong). It has no force, reset or drop option. It prints host and database only.
 */
loadRootEnv({ overrideCv: false })
const geoFile = new URL('./__fixtures__/geo-test.json', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')

try {
  const { display } = assertCloudSeedAllowed({ env: process.env, argv: process.argv.slice(2), publicDemoPassword: DEMO_PASSWORD })
  console.log(`Target: ${display}`)
  const client = new MongoClient(process.env.MONGO_URL as string, { serverSelectionTimeoutMS: 15_000 })
  try {
    await client.connect()
    const result = await initializeCloudDemo(client.db('somgov_demo_shared'), { password: process.env.SOMGOV_SEED_PASSWORD as string, geoFile })
    console.log('Initialized the shared fictional demo database.')
    if (result.indexConflicts.length) console.warn(`Index conflicts (not changed, resolve by hand): ${result.indexConflicts.join('; ')}`)
  } finally {
    await client.close().catch(() => undefined)
  }
} catch (error) {
  if (error instanceof CloudSeedRefusal) {
    console.error(`Refused: ${error.message}`)
  } else {
    console.error(`Initialization failed: ${error instanceof Error ? error.message.replace(/mongodb(\+srv)?:\/\/\S+/g, '[connection string hidden]') : 'unknown error'}`)
    console.error('Records already written were NOT deleted. The seed lock is marked failed; inspect before any retry.')
  }
  process.exitCode = 1
}
