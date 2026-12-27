import Redis from 'ioredis'
import { isDemoMode } from './test-env'

export interface EventBus {
  mode: 'server' | 'memory'
  publish(channel: string, payload: unknown): Promise<void>
  subscribe(handler: (channel: string, payload: unknown) => void): () => void
}

export async function createBus(): Promise<EventBus> {
  const url = process.env.REDIS_URL
  if (url && process.env.NODE_ENV !== 'test' && !isDemoMode()) {
    try {
      const pub = new Redis(url, { connectTimeout: 1500, maxRetriesPerRequest: 1, lazyConnect: true })
      const sub = new Redis(url, { connectTimeout: 1500, maxRetriesPerRequest: 1, lazyConnect: true })
      await pub.connect()
      await sub.connect()
      const handlers = new Set<(channel: string, payload: unknown) => void>()
      await sub.psubscribe('somgov:*')
      sub.on('pmessage', (_pattern, channel, message) => {
        const name = channel.replace(/^somgov:/, '')
        const payload = JSON.parse(message) as unknown
        for (const handler of handlers) handler(name, payload)
      })
      return {
        mode: 'server',
        async publish(channel, payload) {
          await pub.publish(`somgov:${channel}`, JSON.stringify(payload))
        },
        subscribe(handler) {
          handlers.add(handler)
          return () => handlers.delete(handler)
        },
      }
    } catch {
      // Redis is optional in local dev. The health endpoint reports memory mode.
    }
  }
  const handlers = new Set<(channel: string, payload: unknown) => void>()
  return {
    mode: 'memory',
    async publish(channel, payload) {
      for (const handler of handlers) handler(channel, payload)
    },
    subscribe(handler) {
      handlers.add(handler)
      return () => handlers.delete(handler)
    },
  }
}
