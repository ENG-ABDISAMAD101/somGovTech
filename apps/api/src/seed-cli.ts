import { MongoClient } from 'mongodb'
import { ensureIndexes, seed } from './seed'

const url = process.env.MONGO_URL || 'mongodb://localhost:27017/somgov'
const client = new MongoClient(url)
await client.connect()
const db = client.db(url.split('/').pop()?.split('?')[0] || 'somgov')
await ensureIndexes(db)
if ((await db.collection('users').countDocuments()) === 0 || process.argv.includes('--force')) {
  if (process.argv.includes('--force')) {
    const names = await db.listCollections().toArray()
    for (const name of names) await db.collection(name.name).deleteMany({})
  }
  await seed(db)
  console.log('Seeded SOMGOV')
} else {
  console.log('Database already has users. Pass --force to reseed.')
}
await client.close()
