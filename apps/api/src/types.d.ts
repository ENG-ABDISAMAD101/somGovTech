import type { Db } from 'mongodb'
import type { AuthUser } from '@somgov/shared'
import type { EventBus } from './bus'
import type { ObjectStorage } from './storage'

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

declare module 'pdf-parse' {
  const pdf: (data: Buffer) => Promise<{ text: string }>
  export default pdf
}

declare module 'whatsapp-web.js' {
  export class LocalAuth {
    constructor(options?: { dataPath?: string })
  }
  export class Client {
    constructor(options?: unknown)
    on(event: string, handler: (...args: any[]) => void): void
    initialize(): Promise<void>
    destroy(): Promise<void>
  }
}
