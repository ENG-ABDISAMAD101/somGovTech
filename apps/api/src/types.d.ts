import type { Collection, Db, Document } from 'mongodb'
import type { AuthUser } from '@somgov/shared'
import type { EventBus } from './bus'
import type { ObjectStorage } from './storage'

/**
 * Every SOMGOV collection uses string ids (UUIDs or readable slugs), never ObjectId. Untyped
 * `db.collection(name)` therefore returns the driver's own `Document` shape with a string `_id`, so id
 * filters and inserts are checked as strings. Pass an explicit type argument where a field needs stricter typing.
 */
declare module 'mongodb' {
  interface StringIdDocument extends Document {
    _id: string
  }
  interface Db {
    collection(name: string): Collection<StringIdDocument>
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    db: Db
    bus: EventBus
    storage: ObjectStorage
    runtime: { mongoMode: string; redisMode: string; storageMode: string }
    requireUser: ReturnType<typeof import('./guard').requireUser>
  }
  interface FastifyRequest {
    authUser?: AuthUser
  }
}
