import type { EventBus } from '../../bus'
import { connectWhatsApp, disconnectWhatsApp, whatsappState } from '../../whatsapp'
import type { MessagingProvider, NormalizedInbound, ProviderStatus, SendMeta } from './types'

/** Ships first: wraps existing whatsapp-web.js LocalAuth session. */
export function createWhatsAppWebAdapter(bus: EventBus, sessionPath: string): MessagingProvider {
  let handler: ((msg: NormalizedInbound) => Promise<void>) | null = null

  return {
    async connect() {
      const state = await connectWhatsApp(bus, sessionPath)
      return mapStatus(state)
    },
    async disconnect() {
      return mapStatus(await disconnectWhatsApp())
    },
    status() {
      return mapStatus(whatsappState())
    },
    async sendText(_to: string, _body: string, _meta?: SendMeta) {
      // Replies are handled inside the web.js message handler via message.reply today.
      throw new Error('whatsapp-web.js outbound send uses message.reply in the inbound handler')
    },
    onMessage(h) {
      handler = h
      void handler
    },
  }
}

function mapStatus(state: ReturnType<typeof whatsappState>): ProviderStatus {
  const status =
    state.status === 'ready'
      ? 'connected'
      : state.status === 'qr'
        ? 'qr'
        : state.status === 'error'
          ? 'error'
          : 'disconnected'
  return {
    adapter: state.adapter,
    status,
    lastError: state.lastError,
    qrDataUrl: state.qrDataUrl,
    enabled: state.enabled,
  }
}
