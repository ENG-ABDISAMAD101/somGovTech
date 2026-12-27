import type { MessagingProvider, NormalizedInbound, ProviderStatus, SendMeta } from './types'

/** Stub adapter — implement Meta Cloud API send/webhook later. Interface is stable. */
export function createCloudApiAdapter(): MessagingProvider {
  let handler: ((msg: NormalizedInbound) => Promise<void>) | null = null
  const state: ProviderStatus = {
    adapter: 'whatsapp-cloud-api',
    status: 'disconnected',
    lastError: 'Cloud API adapter is stubbed. Set WHATSAPP_PROVIDER=webjs for production demo.',
    qrDataUrl: null,
    enabled: Boolean(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID),
  }

  return {
    async connect() {
      state.status = state.enabled ? 'connected' : 'error'
      if (!state.enabled) state.lastError = 'WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID missing'
      else state.lastError = null
      return { ...state }
    },
    async disconnect() {
      state.status = 'disconnected'
      return { ...state }
    },
    status() {
      return { ...state }
    },
    async sendText(to, body) {
      if (!process.env.WHATSAPP_TOKEN || !process.env.WHATSAPP_PHONE_NUMBER_ID) {
        throw new Error('Cloud API not configured')
      }
      await fetch(`https://graph.facebook.com/v20.0/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to,
          type: 'text',
          text: { body },
        }),
      })
    },
    onMessage(h) {
      handler = h
    },
  }
}

export type { SendMeta }
