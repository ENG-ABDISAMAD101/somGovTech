export type ProviderStatus = {
  adapter: string
  status: 'disconnected' | 'qr' | 'connecting' | 'connected' | 'error'
  lastError: string | null
  qrDataUrl: string | null
  enabled: boolean
}

export type NormalizedInbound = {
  providerMessageId?: string
  from: string
  body: string
  transcript?: string
  mediaType?: 'text' | 'audio' | 'image' | 'document' | 'location'
  location?: { lat: number; lng: number }
  raw?: unknown
}

export type SendMeta = {
  replyToId?: string
  buttons?: Array<{ id: string; title: string }>
}

export interface MessagingProvider {
  connect(): Promise<ProviderStatus>
  disconnect(): Promise<ProviderStatus>
  status(): ProviderStatus
  sendText(to: string, body: string, meta?: SendMeta): Promise<void>
  onMessage(handler: (msg: NormalizedInbound) => Promise<void>): void
}
