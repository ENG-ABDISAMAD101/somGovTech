import type { Db } from 'mongodb'
import { CLOUD_DB_NAME, CloudSeedRefusal, passwordProblem } from './cloud-guard'
import { DEMO_PASSWORD, ensureIndexes, seed } from './seed'

const LOCK = '_seed_lock'

export interface CloudSeedResult {
  status: 'complete'
  indexConflicts: string[]
}

/** True when any collection (other than the seed lock) holds at least one document. Empty collections are fine. */
async function nonEmptyCollections(db: Db): Promise<string[]> {
  const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name).filter((n) => !n.startsWith('system.') && n !== LOCK)
  const filled: string[] = []
  for (const name of names) if ((await db.collection(name).estimatedDocumentCount()) > 0 || (await db.collection(name).findOne({}, { projection: { _id: 1 } }))) filled.push(name)
  return filled
}

/**
 * One-time initialization of the shared fictional demo database. Never deletes, drops or overwrites.
 * - refuses any database that is not named exactly somgov_demo_shared;
 * - refuses a database that already holds records or a seed lock (so it cannot run twice or concurrently);
 * - on failure it keeps whatever was written, marks the lock `failed` and reports; a person decides what to do.
 */
export async function initializeCloudDemo(db: Db, opts: { password: string; geoFile: string }): Promise<CloudSeedResult> {
  if (db.databaseName !== CLOUD_DB_NAME) throw new CloudSeedRefusal(`Database must be "${CLOUD_DB_NAME}".`)
  const problem = passwordProblem(opts.password, DEMO_PASSWORD)
  if (problem) throw new CloudSeedRefusal(problem)
  const filled = await nonEmptyCollections(db)
  if (filled.length) throw new CloudSeedRefusal(`Database is not empty (${filled.length} collection(s) hold records). Nothing was changed.`)
  try {
    // The lock id is unique: a second or concurrent run fails here before writing anything.
    await db.collection<{ _id: string }>(LOCK).insertOne({ _id: 'init', status: 'running', startedAt: new Date().toISOString() } as never)
  } catch (error: any) {
    if (error?.code === 11000) throw new CloudSeedRefusal('Initialization already started or finished (seed lock exists). Nothing was changed.')
    throw error
  }
  const lock = db.collection(LOCK)
  try {
    const { conflicts } = await ensureIndexes(db, { destructive: false })
    // Re-check after taking the lock: another writer may have slipped in between the check and the lock.
    const late = await nonEmptyCollections(db)
    if (late.length) throw new CloudSeedRefusal('Records appeared during initialization. Stopped without writing seed data.')
    await seed(db, { geoFile: opts.geoFile, password: opts.password })
    await lock.updateOne({ _id: 'init' as never }, { $set: { status: 'complete', finishedAt: new Date().toISOString(), indexConflicts: conflicts } })
    return { status: 'complete', indexConflicts: conflicts }
  } catch (error) {
    await lock.updateOne({ _id: 'init' as never }, { $set: { status: 'failed', failedAt: new Date().toISOString(), error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' } }).catch(() => undefined)
    throw error
  }
}
