'use client'

import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, MessageCircle, Power, QrCode, RefreshCw, Smartphone } from 'lucide-react'
import { toast } from 'sonner'
import { useApi } from '@/lib/auth'

type WhatsAppStatus = 'idle' | 'starting' | 'qr' | 'ready' | 'error'

type WhatsAppState = {
  adapter: string
  status: WhatsAppStatus
  lastError: string | null
  qrDataUrl: string | null
  enabled: boolean
}

const STATUS_COPY: Record<WhatsAppStatus, { label: string; hint: string; tone: string; dot: string }> = {
  idle: {
    label: 'Off',
    hint: 'WhatsApp is disconnected. Switch it on to link a phone.',
    tone: 'text-slate-600 bg-slate-100 ring-slate-200',
    dot: 'bg-slate-400',
  },
  starting: {
    label: 'Starting',
    hint: 'Opening WhatsApp Web. This takes a few seconds.',
    tone: 'text-amber-700 bg-amber-50 ring-amber-200',
    dot: 'bg-amber-500 animate-pulse',
  },
  qr: {
    label: 'Scan needed',
    hint: 'Scan the QR code with the WhatsApp app on the phone you want to link.',
    tone: 'text-sky-700 bg-sky-50 ring-sky-200',
    dot: 'bg-sky-500 animate-pulse',
  },
  ready: {
    label: 'Connected',
    hint: 'SOMGOV is answering WhatsApp messages on the linked number.',
    tone: 'text-emerald-700 bg-emerald-50 ring-emerald-200',
    dot: 'bg-emerald-500',
  },
  error: {
    label: 'Error',
    hint: 'Connection failed. See the details below, then try again.',
    tone: 'text-rose-700 bg-rose-50 ring-rose-200',
    dot: 'bg-rose-500',
  },
}

export default function WhatsAppPage() {
  const { api } = useApi()
  const [state, setState] = useState<WhatsAppState | null>(null)
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const next = await api<WhatsAppState>('/whatsapp/status')
      setState(next)
      setLoadError(null)
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Could not load WhatsApp status')
    }
  }, [api])

  useEffect(() => {
    void refresh()
    const timer = setInterval(() => void refresh(), 3000)
    return () => clearInterval(timer)
  }, [refresh])

  const isOn = state ? state.status !== 'idle' && state.status !== 'error' : false

  async function setPower(next: boolean, force = false) {
    setBusy(true)
    try {
      if (next) {
        const started = await api<WhatsAppState>('/whatsapp/connect', {
          method: 'POST',
          body: JSON.stringify({ force }),
        })
        setState(started)
        toast.success(force ? 'Reconnecting WhatsApp' : 'Starting WhatsApp')
      } else {
        const stopped = await api<WhatsAppState>('/whatsapp/disconnect', { method: 'POST' })
        setState(stopped)
        toast.success('WhatsApp switched off')
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'WhatsApp request failed')
    } finally {
      setBusy(false)
      void refresh()
    }
  }

  const copy = state ? STATUS_COPY[state.status] ?? STATUS_COPY.idle : STATUS_COPY.idle

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-emerald-700">Citizen channel</p>
          <h1 className="mt-1 flex items-center gap-3 text-3xl font-semibold text-slate-900">
            <MessageCircle className="h-8 w-8 text-emerald-600" aria-hidden />
            WhatsApp
          </h1>
          <p className="mt-1 max-w-xl text-sm text-slate-500">
            Link a phone to let citizens ask SOMGOV questions over WhatsApp. Switch it off at any time.
          </p>
        </div>
        <span className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-sm font-medium ring-1 ${copy.tone}`}>
          <span className={`h-2.5 w-2.5 rounded-full ${copy.dot}`} />
          {state ? copy.label : <span className="skeleton inline-block h-4 w-24 align-middle" />}
        </span>
      </header>

      {loadError && (
        <div className="flex items-start gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <div>
            <p className="font-medium">Cannot reach WhatsApp status</p>
            <p className="mt-1 text-rose-700">{loadError}</p>
          </div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_1.1fr]">
        {/* Power card */}
        <section className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">Connection</h2>
              <p className="mt-1 text-sm text-slate-500">{state ? copy.hint : <span className="skeleton inline-block h-3 w-56 align-middle" />}</p>
            </div>
            <div className="flex flex-col items-end gap-2">
              <button
                type="button"
                role="switch"
                aria-checked={isOn}
                aria-label="Turn WhatsApp on or off"
                disabled={busy || !state}
                onClick={() => void setPower(!isOn)}
                style={{
                  background: isOn
                    ? 'linear-gradient(135deg, #34D399 0%, #16A34A 100%)'
                    : 'linear-gradient(135deg, #F1F5F9 0%, #CBD5E1 100%)',
                  boxShadow: isOn
                    ? '0 6px 20px -4px rgba(22,163,74,0.55), inset 0 1px 2px rgba(255,255,255,0.35)'
                    : 'inset 0 2px 4px rgba(15,23,42,0.12), 0 1px 2px rgba(15,23,42,0.08)',
                }}
                className="group relative h-11 w-28 cursor-pointer rounded-full transition-all duration-500 ease-out focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-200 disabled:cursor-not-allowed disabled:opacity-60 active:scale-95"
              >
                <span
                  className={`pointer-events-none absolute inset-0 flex items-center text-xs font-semibold uppercase tracking-wider transition-all duration-500 ${
                    isOn ? 'justify-start pl-4 text-white/95' : 'justify-end pr-4 text-slate-500'
                  }`}
                >
                  {isOn ? 'On' : 'Off'}
                </span>
                <span
                  style={{
                    background: '#FFFFFF',
                    boxShadow: isOn
                      ? '0 0 0 4px rgba(255,255,255,0.35), 0 4px 10px rgba(15,23,42,0.25)'
                      : '0 2px 6px rgba(15,23,42,0.25)',
                  }}
                  className={`absolute top-1 flex h-9 w-9 items-center justify-center rounded-full transition-all duration-500 ease-out ${
                    isOn ? 'translate-x-[4.25rem]' : 'translate-x-1'
                  }`}
                >
                  <Power
                    className={`h-4 w-4 transition-colors duration-500 ${isOn ? 'text-emerald-600' : 'text-slate-400'} ${
                      busy ? 'animate-pulse' : ''
                    }`}
                    aria-hidden
                  />
                </span>
              </button>
              <span className="text-[11px] font-medium text-slate-400">
                {busy ? 'Working…' : isOn ? 'Tap to switch off' : 'Tap to switch on'}
              </span>
            </div>
          </div>

          <dl className="mt-6 grid grid-cols-2 gap-4 text-sm">
            <div className="rounded-2xl bg-slate-50 p-4">
              <dt className="text-xs uppercase tracking-wide text-slate-500">Status</dt>
              <dd className="mt-1 font-medium text-slate-900">{state ? copy.label : <span className="skeleton inline-block h-4 w-24 align-middle" />}</dd>
            </div>
            <div className="rounded-2xl bg-slate-50 p-4">
              <dt className="text-xs uppercase tracking-wide text-slate-500">Starts on boot</dt>
              <dd className="mt-1 font-medium text-slate-900">{state ? (state.enabled ? 'Yes' : 'No') : <span className="skeleton block h-4 w-10" />}</dd>
            </div>
            <div className="col-span-2 rounded-2xl bg-slate-50 p-4">
              <dt className="text-xs uppercase tracking-wide text-slate-500">Engine</dt>
              <dd className="mt-1 font-mono text-xs text-slate-700">{state?.adapter ?? 'whatsapp-web.js'}</dd>
            </div>
          </dl>

          <div className="mt-6 flex flex-wrap gap-3">
            <button
              type="button"
              disabled={busy || !state}
              onClick={() => void setPower(true, true)}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className="h-4 w-4" aria-hidden />
              Reconnect
            </button>
            <button
              type="button"
              onClick={() => void refresh()}
              className="inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-medium text-slate-500 transition hover:text-slate-900"
            >
              Refresh status
            </button>
          </div>

          {state?.lastError && (
            <div className="mt-6 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
              <p className="font-medium">Last error</p>
              <p className="mt-1 break-words font-mono text-xs text-rose-700">{state.lastError}</p>
            </div>
          )}
        </section>

        {/* QR / ready card */}
        <section className="flex min-h-[360px] flex-col items-center justify-center rounded-3xl bg-gradient-to-br from-white to-slate-50 p-6 text-center shadow-sm ring-1 ring-slate-200">
          {!state && !loadError ? (
            <div className="flex flex-col items-center gap-4" aria-busy="true" aria-label="Loading">
              <div className="skeleton h-64 w-64 !rounded-3xl" />
              <div className="skeleton h-4 w-40" />
              <div className="skeleton h-3 w-56" />
            </div>
          ) : state?.status === 'qr' && state.qrDataUrl ? (
            <>
              <div className="rounded-3xl bg-white p-4 shadow-lg ring-1 ring-slate-200">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={state.qrDataUrl} alt="WhatsApp login QR code" className="h-64 w-64" />
              </div>
              <h3 className="mt-6 flex items-center gap-2 text-lg font-semibold text-slate-900">
                <QrCode className="h-5 w-5 text-sky-600" aria-hidden />
                Scan to link
              </h3>
              <ol className="mt-3 space-y-1 text-sm text-slate-500">
                <li>1. Open WhatsApp on your phone</li>
                <li>2. Settings → Linked devices → Link a device</li>
                <li>3. Point the camera at this code</li>
              </ol>
            </>
          ) : state?.status === 'ready' ? (
            <>
              <div className="flex h-24 w-24 items-center justify-center rounded-full bg-emerald-50 ring-8 ring-emerald-100">
                <CheckCircle2 className="h-12 w-12 text-emerald-600" aria-hidden />
              </div>
              <h3 className="mt-6 text-lg font-semibold text-slate-900">Linked and answering</h3>
              <p className="mt-2 flex items-center gap-2 text-sm text-slate-500">
                <Smartphone className="h-4 w-4" aria-hidden />
                Messages to the linked number get SOMGOV replies.
              </p>
            </>
          ) : state?.status === 'starting' ? (
            <>
              <div className="h-16 w-16 animate-spin rounded-full border-4 border-amber-200 border-t-amber-500" />
              <h3 className="mt-6 text-lg font-semibold text-slate-900">Starting WhatsApp Web</h3>
              <p className="mt-2 text-sm text-slate-500">The QR code appears here as soon as it is ready.</p>
            </>
          ) : (
            <>
              <div className="flex h-24 w-24 items-center justify-center rounded-full bg-slate-100">
                <MessageCircle className="h-10 w-10 text-slate-400" aria-hidden />
              </div>
              <h3 className="mt-6 text-lg font-semibold text-slate-900">Not connected</h3>
              <p className="mt-2 max-w-xs text-sm text-slate-500">Switch WhatsApp on to show a QR code for linking.</p>
            </>
          )}
        </section>
      </div>
    </div>
  )
}
