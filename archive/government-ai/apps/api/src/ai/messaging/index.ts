import path from 'node:path'
import type { EventBus } from '../../bus'
import { repoRoot } from '../../http'
import { createCloudApiAdapter } from './cloud-api'
import { createWhatsAppWebAdapter } from './whatsapp-web'
import type { MessagingProvider } from './types'

export type { MessagingProvider, NormalizedInbound, ProviderStatus, SendMeta } from './types'

export function createMessagingProvider(bus: EventBus): MessagingProvider {
  const kind = (process.env.WHATSAPP_PROVIDER || 'webjs').toLowerCase()
  if (kind === 'cloud') return createCloudApiAdapter()
  return createWhatsAppWebAdapter(bus, path.join(repoRoot(), 'data', 'whatsapp-session'))
}
