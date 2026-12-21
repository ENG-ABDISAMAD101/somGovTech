'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Camera, Loader2, Radio, RefreshCw, ScanLine } from 'lucide-react'
import { useApi } from '@/lib/auth'

type AnprEvent = {
  eventId?: string
  _id?: string
  cameraId?: string
  timestamp?: string
  recognizedPlate?: string
  ocrConfidence?: number
  ocrStatus?: string
  taxStatus?: string | null
  licenseStatus?: string | null
  display?: { displayStatus?: string; color?: string; conditions?: string[] }
  vehicleClass?: string
  registry?: string
  source?: string
  vehicle?: { plate?: { raw?: string }; category?: string; color?: string; source?: string } | null
  detectionConfidence?: number
}

type Analytics = {
  eventCount?: number
  byClass?: Record<string, number>
  byTax?: Record<string, number>
  metrics?: Record<string, unknown>
}

function tone(color?: string) {
  if (color === 'red' || color === 'RED') return 'bg-red-500/20 text-red-300 border-red-500/40'
  if (color === 'green' || color === 'GREEN' || color === 'PAID') return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
  if (color === 'yellow' || color === 'EXPIRED') return 'bg-amber-500/20 text-amber-200 border-amber-500/40'
  return 'bg-slate-500/20 text-slate-300 border-slate-500/40'
}

export default function CarlaCctvPage() {
  const { api, token } = useApi()
  const [events, setEvents] = useState<AnprEvent[]>([])
  const [analytics, setAnalytics] = useState<Analytics | null>(null)
  const [selected, setSelected] = useState<AnprEvent | null>(null)
  const [detail, setDetail] = useState<any>(null)
  const [cameraOnline, setCameraOnline] = useState(false)
  const [frameUrl, setFrameUrl] = useState<string | null>(null)
  const frameRef = useRef<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const cameraId = 'cam-cctv-01'

  const refresh = useCallback(async () => {
    try {
      setError(null)
      const [ev, an, st] = await Promise.all([
        api<{ events: AnprEvent[] }>('/carla/anpr/events?limit=40'),
        api<Analytics>('/carla/traffic/analytics'),
        api<{ live: any; camera: any }>(`/carla/cameras/${cameraId}/status`).catch(() => ({ live: null, camera: null })),
      ])
      setEvents(ev.events || [])
      setAnalytics(an)
      const online = Boolean(st.live?.connectionStatus === 'online' || st.camera?.connectionStatus === 'online')
      setCameraOnline(online)
      if (token) {
        const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/carla/cameras/${cameraId}/frame`, {
          headers: { Authorization: `Bearer ${token}` },
        })
        if (res.ok) {
          const blob = await res.blob()
          const url = URL.createObjectURL(blob)
          if (frameRef.current) URL.revokeObjectURL(frameRef.current)
          frameRef.current = url
          setFrameUrl(url)
        }
      }
    } catch (e: any) {
      setError(e?.message || 'Failed to load CARLA CCTV')
    } finally {
      setLoading(false)
    }
  }, [api, token])

  useEffect(() => {
    void refresh()
    const id = setInterval(() => void refresh(), 2500)
    return () => clearInterval(id)
  }, [refresh])

  useEffect(() => {
    if (!selected?.recognizedPlate) {
      setDetail(null)
      return
    }
    void api(`/carla/vehicles/${encodeURIComponent(selected.recognizedPlate)}`)
      .then(setDetail)
      .catch(() => setDetail(null))
  }, [api, selected])

  const stats = useMemo(() => {
    return [
      { label: 'Events (1h)', value: analytics?.eventCount ?? 0 },
      { label: 'Feed', value: cameraOnline ? 'ONLINE' : 'WAITING' },
      { label: 'Source', value: 'simulated' },
    ]
  }, [analytics, cameraOnline])

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-[#070b12] text-slate-100">
      <div className="border-b border-white/10 bg-[#0b1220] px-6 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-cyan-400/80">SOMGOV · Surveillance</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight">Live CARLA CCTV + AI ANPR</h1>
            <p className="mt-1 text-sm text-slate-400">Simulation feed only · tax ≠ licence · detections ≠ violations</p>
          </div>
          <button
            type="button"
            onClick={() => void refresh()}
            className="inline-flex items-center gap-2 rounded-md border border-white/10 bg-white/5 px-3 py-2 text-sm hover:bg-white/10"
          >
            <RefreshCw className="h-4 w-4" /> Refresh
          </button>
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-2 p-16 text-slate-400">
          <Loader2 className="h-5 w-5 animate-spin" /> Loading pipeline…
        </div>
      ) : (
        <div className="grid gap-4 p-4 lg:grid-cols-[1.4fr_1fr]">
          <section className="space-y-4">
            <div className="overflow-hidden rounded-xl border border-white/10 bg-[#0d1524]">
              <div className="flex items-center justify-between border-b border-white/10 px-4 py-2 text-sm">
                <span className="inline-flex items-center gap-2">
                  <Camera className="h-4 w-4 text-cyan-400" /> {cameraId}
                </span>
                <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${cameraOnline ? 'border-emerald-500/40 text-emerald-300' : 'border-slate-500/40 text-slate-400'}`}>
                  <Radio className="h-3 w-3" /> {cameraOnline ? 'ONLINE' : 'OFFLINE'}
                </span>
              </div>
              <div className="relative aspect-video bg-black">
                {frameUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={frameUrl}
                    alt="CARLA CCTV frame"
                    className="h-full w-full object-contain"
                    onError={() => setFrameUrl(null)}
                  />
                ) : (
                  <div className="flex h-full flex-col items-center justify-center gap-2 text-slate-500">
                    <ScanLine className="h-10 w-10 opacity-40" />
                    <p className="text-sm">Waiting for bridge heartbeat / ANPR frame</p>
                    <p className="text-xs">Kaggle → POST /carla/anpr/events or /heartbeat</p>
                  </div>
                )}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              {stats.map((s) => (
                <div key={s.label} className="rounded-xl border border-white/10 bg-[#0d1524] px-4 py-3">
                  <p className="text-xs uppercase tracking-wider text-slate-500">{s.label}</p>
                  <p className="mt-1 font-mono text-lg">{s.value}</p>
                </div>
              ))}
            </div>

            {analytics?.byTax && (
              <div className="rounded-xl border border-white/10 bg-[#0d1524] p-4">
                <h2 className="text-sm font-medium text-slate-300">Tax / alert mix (1h)</h2>
                <div className="mt-3 flex flex-wrap gap-2">
                  {Object.entries(analytics.byTax).map(([k, v]) => (
                    <span key={k} className={`rounded-md border px-2 py-1 font-mono text-xs ${tone(k)}`}>
                      {k}: {v}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </section>

          <section className="space-y-4">
            <div className="rounded-xl border border-white/10 bg-[#0d1524]">
              <div className="border-b border-white/10 px-4 py-3 text-sm font-medium">ANPR event feed</div>
              <div className="max-h-[420px] overflow-y-auto">
                {events.length === 0 ? (
                  <p className="p-4 text-sm text-slate-500">No simulation ANPR events yet.</p>
                ) : (
                  events.map((ev) => {
                    const id = ev.eventId || ev._id || ''
                    const status = ev.display?.displayStatus || ev.taxStatus || ev.ocrStatus || '—'
                    const color = ev.display?.color || status
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setSelected(ev)}
                        className="flex w-full items-start justify-between gap-3 border-b border-white/5 px-4 py-3 text-left hover:bg-white/5"
                      >
                        <div>
                          <p className="font-mono text-base tracking-wider">{ev.recognizedPlate || '—'}</p>
                          <p className="mt-1 text-xs text-slate-500">
                            {ev.cameraId} · {ev.timestamp ? new Date(ev.timestamp).toLocaleTimeString() : '—'} ·{' '}
                            {Math.round((ev.ocrConfidence || 0) * 100)}%
                          </p>
                        </div>
                        <span className={`shrink-0 rounded-md border px-2 py-1 text-xs ${tone(color)}`}>{status}</span>
                      </button>
                    )
                  })
                )}
              </div>
            </div>

            <div className="rounded-xl border border-white/10 bg-[#0d1524] p-4">
              <h2 className="text-sm font-medium text-slate-300">Vehicle detail</h2>
              {!selected ? (
                <p className="mt-2 text-sm text-slate-500">Select an ANPR event.</p>
              ) : (
                <div className="mt-3 space-y-2 text-sm">
                  <p className="font-mono text-xl tracking-wider">{selected.recognizedPlate}</p>
                  <p>OCR: {selected.ocrStatus} ({Math.round((selected.ocrConfidence || 0) * 100)}%)</p>
                  <p>Tax: {selected.taxStatus ?? '—'} · Licence: {selected.licenseStatus ?? '—'}</p>
                  <p>Display: {selected.display?.displayStatus ?? '—'}</p>
                  <p>Registry: {selected.registry ?? '—'} · Source: {selected.source ?? 'simulated'}</p>
                  {detail?.vehicle && (
                    <>
                      <p>Type: {detail.vehicle.category} · Colour: {detail.vehicle.color ?? '—'}</p>
                      <p className="text-xs text-amber-200/80">Simulation environment: {detail.vehicle.simulationEnvironment || 'carla'}</p>
                    </>
                  )}
                  {detail?.owner && (
                    <p className="text-xs text-slate-400">Owner (RBAC): {detail.owner.name}</p>
                  )}
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {error && <p className="px-6 pb-4 text-sm text-red-300">{error}</p>}
    </div>
  )
}
