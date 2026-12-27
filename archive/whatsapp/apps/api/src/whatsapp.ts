import { existsSync, rmSync } from 'node:fs'
import path from 'node:path'
import QRCode from 'qrcode'
import type { Db } from 'mongodb'
import type { EventBus } from './bus'
import { handleInbound } from './knowledge'

let database: Db | null = null
let client: { destroy(): Promise<void> } | null = null
let status: 'idle' | 'starting' | 'qr' | 'ready' | 'error' = 'idle'
let lastError: string | null = null
let qrDataUrl: string | null = null
let connecting = false

export function whatsappState() {
  return {
    adapter: 'whatsapp-web.js',
    status,
    lastError,
    qrDataUrl,
    enabled: process.env.WHATSAPP_ENABLED === 'true',
  }
}

function clearSessionLocks(sessionPath: string) {
  const sessionDir = path.join(sessionPath, 'session')
  for (const name of ['lockfile', 'SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
    const p = path.join(sessionDir, name)
    try {
      if (existsSync(p)) rmSync(p, { force: true })
    } catch {
      // ignore busy files — Chrome kill should free them
    }
  }
}

export async function connectWhatsApp(
  bus: EventBus,
  sessionPath: string,
  opts: { force?: boolean } = {},
) {
  if (opts.force) {
    await disconnectWhatsApp()
  } else if (client && (status === 'ready' || status === 'qr' || status === 'starting')) {
    return whatsappState()
  }
  if (connecting) return whatsappState()

  connecting = true
  status = 'starting'
  lastError = null
  qrDataUrl = null
  clearSessionLocks(sessionPath)

  // Boot Chromium in the background so the HTTP request returns immediately.
  void (async () => {
    try {
      const wwebMod = await import('whatsapp-web.js')
      const wweb = (wwebMod as { default?: typeof wwebMod }).default ?? wwebMod
      const { Client, LocalAuth } = wweb as unknown as {
        Client: new (opts: object) => {
          on(event: string, cb: (...args: any[]) => void): void
          initialize(): Promise<void>
          destroy(): Promise<void>
        }
        LocalAuth: new (opts: { dataPath: string }) => object
      }
      const chromePath =
        process.env.PUPPETEER_EXECUTABLE_PATH ||
        process.env.CHROME_PATH ||
        (process.platform === 'win32'
          ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
          : undefined)

      const instance = new Client({
        authStrategy: new LocalAuth({ dataPath: sessionPath }),
        authTimeoutMs: 120_000,
        puppeteer: {
          headless: process.env.WHATSAPP_HEADLESS !== 'false',
          executablePath: chromePath && existsSync(chromePath) ? chromePath : undefined,
          args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
        },
      })

      instance.on('qr', async (qr: string) => {
        try {
          status = 'qr'
          qrDataUrl = await QRCode.toDataURL(qr)
          await bus.publish('whatsapp', { type: 'qr', dataUrl: qrDataUrl })
        } catch (err) {
          lastError = err instanceof Error ? err.message : 'QR encode failed'
        }
      })
      instance.on('ready', async () => {
        status = 'ready'
        lastError = null
        connecting = false
        qrDataUrl = null
        await bus.publish('whatsapp', { type: 'ready' })
      })
      instance.on('authenticated', () => {
        // Session accepted — drop QR even before full ready
        qrDataUrl = null
      })
      instance.on('auth_failure', (message: string) => {
        status = 'error'
        lastError = String(message)
        connecting = false
        client = null
      })
      instance.on('disconnected', () => {
        if (status !== 'error') status = 'idle'
        connecting = false
        client = null
        qrDataUrl = null
      })
      instance.on('message', async (message: any) => {
        if (message.fromMe) return
        if (!database) return

        // Show WhatsApp "…" typing while we think / call the LLM.
        let chat: { sendStateTyping(): Promise<void>; clearState(): Promise<void> } | null = null
        let typingTimer: ReturnType<typeof setInterval> | null = null
        try {
          chat = await message.getChat()
          await chat.sendStateTyping()
          typingTimer = setInterval(() => {
            void chat?.sendStateTyping().catch(() => undefined)
          }, 8_000)
        } catch {
          // Presence is best-effort; still answer even if typing fails.
        }

        try {
          let transcript: string | undefined
          if (message.hasMedia && (message.type === 'ptt' || message.type === 'audio')) {
            const media = await message.downloadMedia()
            const text = await transcribe(Buffer.from(media.data, 'base64'), media.mimetype)
            transcript = text || ''
          }
          const result = await handleInbound(database, bus, {
            from: message.from,
            body: message.body || '',
            channel: 'whatsapp',
            transcript,
          })
          if (result.reply) await message.reply(result.reply)
        } catch (error) {
          // A failed reply must not crash the whole API (unhandled rejection kills the process).
          console.error('[whatsapp] inbound handling failed:', error instanceof Error ? error.message : error)
        } finally {
          if (typingTimer) clearInterval(typingTimer)
          await chat?.clearState().catch(() => undefined)
        }
      })

      client = instance
      await instance.initialize()
      if (status === 'starting') {
        // initialize resolved without qr/ready yet — keep waiting on events
        status = qrDataUrl ? 'qr' : status
      }
    } catch (error) {
      status = 'error'
      lastError = error instanceof Error ? error.message : 'whatsapp-web.js failed to start'
      client = null
      connecting = false
    }
  })()

  return whatsappState()
}

export async function disconnectWhatsApp() {
  connecting = false
  if (client) await client.destroy().catch(() => undefined)
  client = null
  status = 'idle'
  lastError = null
  qrDataUrl = null
  return whatsappState()
}

export async function transcribe(buffer: Buffer, mime: string): Promise<string | null> {
  if (!process.env.TRANSCRIBE_URL) return null
  const form = new FormData()
  form.set('file', new Blob([buffer], { type: mime }), 'note.ogg')
  form.set('model', 'whisper-1')
  const response = await fetch(process.env.TRANSCRIBE_URL, {
    method: 'POST',
    headers: process.env.TRANSCRIBE_API_KEY ? { Authorization: `Bearer ${process.env.TRANSCRIBE_API_KEY}` } : undefined,
    body: form,
  })
  if (!response.ok) return null
  const json = (await response.json()) as { text?: string }
  return json.text ?? null
}

export function rememberDb(db: Db) {
  database = db
}
