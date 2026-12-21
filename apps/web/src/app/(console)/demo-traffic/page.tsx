'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { hasPermission } from '@somgov/shared'
import { Button, SourceBadge, StatusChip } from '@somgov/ui'
import { MetaDriveLiveVideo } from '@/components/metadrive-live-video'
import { useApi, useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n'
import { useSocket } from '@/lib/socket'

type DemoStatus = {
  running: boolean
  engine: 'metadrive' | 'trajectory'
  cameraId: string | null
  startedAt: string | null
  lastError: string | null
  activeTracks: string[]
  source: 'simulated'
}

type ScenarioVehicle = {
  id: string
  plate: string
  category: string
  taxStatus?: string | null
  licenseStatus?: string | null
  vehicleId?: string | null
  trackId?: string
}

type Scenario = {
  label: string
  camera: { id: string; name: string } | null
  vehicles: ScenarioVehicle[]
}

type DetectionRow = {
  id: string
  plate?: { raw?: string; normalized?: string }
  trackId?: string | null
  taxStatus?: string | null
  licenseStatus?: string | null
  timestamp?: string
  vehicleId?: string | null
  source?: string
}

function latestByTrack(rows: DetectionRow[]) {
  const map = new Map<string, DetectionRow>()
  for (const row of rows) {
    const key = String(row.trackId || '')
    if (!key || map.has(key)) continue
    map.set(key, row)
  }
  return map
}

export default function DemoTrafficPage() {
  const { api, token } = useApi()
  const { user } = useAuth()
  const { t } = useI18n()
  const canRun = user ? hasPermission(user.role, 'demo:run') : false
  const [status, setStatus] = useState<DemoStatus | null>(null)
  const [scenario, setScenario] = useState<Scenario | null>(null)
  const [rows, setRows] = useState<DetectionRow[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    try {
      const [st, sc, ev] = await Promise.all([
        api<DemoStatus>('/demo-traffic/status'),
        api<Scenario>('/demo-traffic/scenario'),
        api<{ detections: DetectionRow[] }>('/demo-traffic/events'),
      ])
      setStatus(st)
      setScenario(sc)
      setRows(ev.detections || [])
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Demo Traffic')
    }
  }, [api])

  useEffect(() => {
    void refresh()
    const timer = setInterval(() => void refresh(), 2500)
    return () => clearInterval(timer)
  }, [refresh])

  useSocket((event) => {
    if (event.type !== 'detections') return
    const payload = event.payload as DetectionRow
    if (payload?.source !== 'simulated') return
    if (!['md-1', 'md-2', 'md-3'].includes(String(payload.trackId || ''))) return
    setRows((current) => [payload, ...current.filter((r) => r.id !== payload.id)].slice(0, 60))
  })

  async function start() {
    if (!canRun) return
    setBusy(true)
    setError('')
    try {
      const st = await api<DemoStatus>('/demo-traffic/start', { method: 'POST', body: '{}' })
      setStatus(st)
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Start failed — MetaDrive required')
    } finally {
      setBusy(false)
    }
  }

  async function stop() {
    if (!canRun) return
    setBusy(true)
    try {
      const st = await api<DemoStatus>('/demo-traffic/stop', { method: 'POST', body: '{}' })
      setStatus(st)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Stop failed')
    } finally {
      setBusy(false)
    }
  }

  const byTrack = useMemo(() => latestByTrack(rows), [rows])
  const vehicles = scenario?.vehicles || []
  const running = Boolean(status?.running)

  const licenseTone = (s?: string | null) =>
    s === 'valid' ? 'GREEN' : s === 'expired' ? 'YELLOW' : 'GRAY'

  return (
    <div className="mx-auto flex max-w-[1400px] flex-col gap-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-[#8B8F96]">MetaDrive · live video</p>
          <h1 className="font-serif text-4xl text-[#111827]">{t('demoTraffic.title')}</h1>
          <p className="mt-2 max-w-2xl text-sm text-[#84888F]">
            Continuous MetaDrive video (not stills) — asphalt roads, open terrain, plate tax locks.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SourceBadge source="simulated" light />
          {running ? (
            <span className="rounded-full bg-rose-50 px-3 py-1 text-xs font-semibold text-rose-700">● REC</span>
          ) : (
            <span className="rounded-full bg-[#F3F4F6] px-3 py-1 text-xs text-[#84888F]">Idle</span>
          )}
        </div>
      </header>

      <section className="flex flex-wrap items-center gap-3 rounded-2xl border border-[#E5E7EB] bg-white px-5 py-4">
        {canRun ? (
          <>
            <Button variant="paper" disabled={busy || running} onClick={() => void start()}>
              Start video
            </Button>
            <Button
              variant="ghost"
              className="!text-[#111827] hover:!bg-[#F3F4F6]"
              disabled={busy || !running}
              onClick={() => void stop()}
            >
              Stop
            </Button>
          </>
        ) : (
          <p className="text-sm text-[#84888F]">{t('demoTraffic.needAdmin')}</p>
        )}
        <Link href="/tax" className="text-sm underline underline-offset-4">
          Tax
        </Link>
        {status?.lastError ? <p className="w-full text-sm text-rose-600">{status.lastError}</p> : null}
        {error ? <p className="w-full text-sm text-rose-600">{error}</p> : null}
      </section>

      <div className="grid gap-5 xl:grid-cols-[1fr_300px]">
        <section className="overflow-hidden rounded-2xl border border-[#111827] bg-black shadow-lg">
          <div className="flex items-center justify-between border-b border-white/10 bg-[#0f141c] px-4 py-2 text-xs text-white/70">
            <span className="font-medium tracking-wide">{scenario?.camera?.name || 'KM4 North'} · MetaDrive</span>
            <span className="font-mono uppercase tracking-[0.14em] text-amber-200/90">Simulated video</span>
          </div>
          <MetaDriveLiveVideo token={token} active={running} className="aspect-video w-full" />
          <div className="flex items-center justify-between bg-[#0f141c] px-4 py-2 text-[11px] text-white/55">
            <span className="rounded bg-emerald-600/90 px-2 py-0.5 font-semibold text-white">Normal</span>
            <span>MetaDrive</span>
          </div>
        </section>

        <aside className="space-y-4">
          <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4">
            <h2 className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8B8F96]">Tracked plates</h2>
            <ul className="mt-3 space-y-3">
              {vehicles.map((v) => {
                const hit = byTrack.get(String(v.trackId || v.id))
                const tax = (hit?.taxStatus || v.taxStatus || 'GRAY') as 'GREEN' | 'RED' | 'GRAY'
                const lic = hit?.licenseStatus || v.licenseStatus
                return (
                  <li key={v.id} className="rounded-xl border border-[#E5E7EB] p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-mono text-lg font-semibold tracking-[0.14em] text-[#111827]">{v.plate}</p>
                        <p className="text-[11px] uppercase tracking-wide text-[#8B8F96]">{v.trackId || v.id}</p>
                      </div>
                      <StatusChip light tone={tax} label={tax === 'GREEN' ? 'TAX PAID' : tax === 'RED' ? 'TAX DUE' : 'TAX ?'} />
                    </div>
                    {lic ? (
                      <div className="mt-2">
                        <StatusChip light tone={licenseTone(lic) as 'GREEN' | 'YELLOW' | 'GRAY'} label={String(lic)} />
                      </div>
                    ) : null}
                    {(hit?.vehicleId || v.vehicleId) && (
                      <Link
                        href={`/vehicles/${hit?.vehicleId || v.vehicleId}`}
                        className="mt-2 inline-block text-xs underline underline-offset-2"
                      >
                        Open registry
                      </Link>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        </aside>
      </div>
    </div>
  )
}
