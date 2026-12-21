'use client'

import { FormEvent, ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { Bell, Camera, Film, MapPin, Radio, ScanLine, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import {
  NOT_A_VIOLATION,
  VEHICLE_CATEGORY_LABELS,
  advancePlayback,
  newPlaybackState,
  type PlaybackState,
  type TrafficEvent,
} from '@somgov/shared'
import { SourceBadge } from '@somgov/ui'
import { API, useApi } from '@/lib/auth'
import { useI18n } from '@/lib/i18n'
import { useSocket } from '@/lib/socket'
import { visionPlaybackUrl } from '@/lib/vision-media'
import { ListSkeleton, VideoBlockSkeleton } from '@/components/skeletons'

type CheckpointAlert = {
  id?: string
  detectionId?: string
  kind?: string
  title?: string
  body?: string
  plate?: string | { raw?: string; normalized?: string } | null
  color?: string | null
  category?: string | null
  ownerName?: string | null
  cameraId?: string | null
  cameraName?: string | null
  taxStatus?: string | null
  source?: string | null
  at?: string
  timestamp?: string
  read?: boolean
  vehicleId?: string | null
  /** Position in the recorded monitoring video (seconds), when the alert came from the video. */
  videoTimestamp?: number
  /** Client receive time. Tax-due plates stay on the feed for one minute after this. */
  seenAt?: number
}

/** A tax-due vehicle from the registry. Not a camera sighting. */
type DueVehicle = { id: string; plate: string; category: string | null; color: string | null; ownerName: string | null }

type Monitor = { cameraId: string; cameraName: string; sceneId: string; eventCount: number }

/** Tax-due plates stay on the desk feed for this long after they arrive. */
const TAX_FEED_WINDOW_MS = 60_000
/** The registry's tax-due list is shown one plate at a time, this long each. */
const DUE_ROTATE_MS = 60_000
const DUE_RELOAD_MS = 5 * 60_000
/** Registry lookups for monitoring events are reused for this long. */
const LOOKUP_TTL_MS = 30_000

const COLOUR_HEX: Record<string, string> = {
  red: '#ef4444',
  blue: '#3b82f6',
  white: '#f1f5f9',
  black: '#111827',
  silver: '#cbd5e1',
  grey: '#94a3b8',
  gray: '#94a3b8',
  green: '#22c55e',
  yellow: '#eab308',
  orange: '#f97316',
  brown: '#92400e',
  beige: '#d6c3a1',
  gold: '#ca8a04',
  purple: '#a855f7',
}

function colourHex(colour?: string | null) {
  return COLOUR_HEX[String(colour || '').trim().toLowerCase()] ?? '#94a3b8'
}

function normalizePlate(value?: string | null) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

function plateText(alert: CheckpointAlert | null | undefined) {
  if (!alert?.plate) return ''
  if (typeof alert.plate === 'string') return alert.plate
  return String(alert.plate.raw || alert.plate.normalized || '')
}

function isTaxDueAlert(alert: CheckpointAlert | null | undefined) {
  if (!alert) return false
  if (alert.kind === 'tax_due' || alert.kind === 'tax_due_detection') return true
  if (alert.taxStatus === 'RED') return true
  if (String(alert.title || '').toUpperCase().startsWith('TAX DUE')) return true
  return false
}

function isFresh(alert: CheckpointAlert, at: number) {
  return typeof alert.seenAt === 'number' && at - alert.seenAt < TAX_FEED_WINDOW_MS
}

function categoryLabel(raw?: string | null) {
  if (!raw) return 'Vehicle'
  const key = raw as keyof typeof VEHICLE_CATEGORY_LABELS
  return VEHICLE_CATEGORY_LABELS[key] || raw
}

function isTruckLike(category?: string | null) {
  return /truck|lorry|bus/.test(String(category || '').toLowerCase())
}

function formatWhen(value?: string) {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function fmtClock(seconds: number) {
  const s = Math.max(0, seconds)
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
}

function alertKey(alert: CheckpointAlert) {
  return String(alert.id || alert.detectionId || `${plateText(alert)}-${alert.at || alert.timestamp || ''}`)
}

/** Side-view vehicle silhouette, painted in the vehicle's registered colour. */
function VehicleSilhouette({ category, colour, className }: { category?: string | null; colour?: string | null; className?: string }) {
  const body = colourHex(colour)
  if (isTruckLike(category)) {
    return (
      <svg viewBox="0 0 240 110" className={className} aria-hidden>
        <rect x="12" y="22" width="140" height="58" rx="6" fill={body} />
        <path d="M158 40 H194 L224 66 V80 H158 Z" fill={body} />
        <path d="M166 46 H190 L208 66 H166 Z" fill="rgba(255,255,255,0.45)" />
        <rect x="12" y="76" width="212" height="5" rx="2.5" fill="rgba(0,0,0,0.3)" />
        <Wheel cx={48} cy={86} r={15} />
        <Wheel cx={122} cy={86} r={15} />
        <Wheel cx={190} cy={86} r={15} />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 240 110" className={className} aria-hidden>
      <path
        d="M16 72 V62 Q16 56 24 54 L54 46 L86 22 Q94 16 106 16 H150 Q162 16 172 26 L198 46 L220 54 Q226 56 226 64 V72 Z"
        fill={body}
      />
      <path d="M92 27 H116 V46 H66 Z" fill="rgba(255,255,255,0.45)" />
      <path d="M124 27 H148 Q156 28 162 37 L166 46 H124 Z" fill="rgba(255,255,255,0.45)" />
      <Wheel cx={62} cy={76} r={16} />
      <Wheel cx={180} cy={76} r={16} />
    </svg>
  )
}

function Wheel({ cx, cy, r }: { cx: number; cy: number; r: number }) {
  return (
    <g>
      <circle cx={cx} cy={cy} r={r} fill="#0b1220" />
      <circle cx={cx} cy={cy} r={r * 0.42} fill="#cbd5e1" />
    </g>
  )
}

/** Small colour-tinted avatar for feed rows. */
function MiniAvatar({ category, colour }: { category?: string | null; colour?: string | null }) {
  const hex = colourHex(colour)
  return (
    <div
      className="flex h-12 w-14 shrink-0 items-center justify-center rounded-2xl p-1.5 shadow-[inset_0_-6px_12px_rgba(0,0,0,0.18)]"
      style={{ background: `linear-gradient(145deg, ${hex}, ${hex}99)` }}
    >
      <VehicleSilhouette category={category} colour={colour} className="h-full w-full drop-shadow-sm" />
    </div>
  )
}

/** Placeholder shaped like the profile card, shown while the plate lookup is pending. */
function ProfileSkeleton() {
  return (
    <section className="overflow-hidden rounded-[28px] bg-white shadow-[0_30px_60px_-24px_rgba(15,23,42,0.2)] ring-1 ring-slate-900/5" aria-busy="true" aria-label="Loading profile">
      <div className="grid animate-pulse lg:grid-cols-[340px_1fr]">
        <div className="flex flex-col items-center justify-center gap-6 bg-slate-200 px-8 py-10">
          <div className="h-44 w-44 rounded-full bg-slate-300" />
          <div className="h-3 w-24 rounded bg-slate-300" />
          <div className="h-12 w-56 rounded-xl bg-slate-300" />
        </div>
        <div className="flex flex-col gap-6 p-6 sm:p-8">
          <div className="space-y-3">
            <div className="h-3 w-28 rounded bg-slate-200" />
            <div className="h-7 w-64 rounded bg-slate-200" />
            <div className="h-3 w-80 max-w-full rounded bg-slate-100" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 6 }).map((_, index) => (
              <div key={index} className="space-y-2 rounded-2xl bg-slate-50 p-3.5 ring-1 ring-slate-900/5">
                <div className="h-2.5 w-20 rounded bg-slate-200" />
                <div className="h-4 w-32 rounded bg-slate-200" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-2xl bg-slate-50 p-3.5 ring-1 ring-slate-900/5">
      <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">{label}</p>
      <div className="mt-1 truncate text-sm font-medium text-slate-900">{children}</div>
    </div>
  )
}

function PlateCaptureDialog({ onCapture, onClose }: { onCapture: (plate: string) => void; onClose: () => void }) {
  const { api } = useApi()
  const videoRef = useRef<HTMLVideoElement>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [cameraReady, setCameraReady] = useState(false)
  const canUseCamera = typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia)

  useEffect(() => {
    if (!canUseCamera) return
    let stream: MediaStream | null = null
    let cancelled = false
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
      .then((s) => {
        if (cancelled) {
          s.getTracks().forEach((track) => track.stop())
          return
        }
        stream = s
        if (videoRef.current) {
          videoRef.current.srcObject = s
          void videoRef.current.play().catch(() => undefined)
        }
        setCameraReady(true)
      })
      .catch(() => setError('Camera access was blocked. Allow the camera, or upload a photo below.'))
    return () => {
      cancelled = true
      stream?.getTracks().forEach((track) => track.stop())
    }
  }, [canUseCamera])

  async function sendFrame(blob: Blob) {
    setBusy(true)
    setError('')
    try {
      const form = new FormData()
      form.append('frame', blob, 'plate-capture.jpg')
      const cv = await api<{ plate?: string | null; detections?: Array<{ plate?: string }> }>('/live/plate-ocr', {
        method: 'POST',
        body: form,
      })
      const plate = normalizePlate(cv.plate || cv.detections?.[0]?.plate)
      if (!plate) {
        setError('No plate read. Hold the plate steady in the frame and try again.')
        return
      }
      onCapture(plate)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Plate read failed')
    } finally {
      setBusy(false)
    }
  }

  function shoot() {
    const video = videoRef.current
    if (!video || !video.videoWidth) return
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    canvas.getContext('2d')?.drawImage(video, 0, 0)
    canvas.toBlob((blob) => {
      if (blob) void sendFrame(blob)
    }, 'image/jpeg', 0.92)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Capture plate">
      <div className="w-full max-w-xl overflow-hidden rounded-[28px] bg-slate-950 text-white shadow-2xl ring-1 ring-white/10">
        <div className="flex items-center justify-between px-5 py-4">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-emerald-300">Plate capture</p>
            <p className="text-sm text-slate-300">Point the camera at the plate, then capture.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 hover:bg-white/20">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="relative mx-5 aspect-video overflow-hidden rounded-2xl bg-black ring-1 ring-white/10">
          {canUseCamera ? (
            <video ref={videoRef} muted playsInline className="h-full w-full object-cover" />
          ) : null}
          {cameraReady ? (
            <div className="pointer-events-none absolute inset-[18%] rounded-xl border-2 border-dashed border-emerald-300/70" />
          ) : null}
          {!cameraReady && !error ? (
            <div className="absolute inset-0 flex items-center justify-center text-sm text-slate-400">Starting camera…</div>
          ) : null}
        </div>

        {error ? <p className="mx-5 mt-3 text-sm text-rose-300">{error}</p> : null}

        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-5">
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-white/10 px-4 py-2 text-xs font-semibold text-white hover:bg-white/20">
            <Camera className="h-3.5 w-3.5" />
            Use a photo
            <input
              type="file"
              accept="image/*"
              capture="environment"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (file) void sendFrame(file)
                event.target.value = ''
              }}
            />
          </label>
          <button
            type="button"
            onClick={shoot}
            disabled={!cameraReady || busy}
            className="inline-flex h-12 items-center gap-2 rounded-full bg-emerald-400 px-6 text-sm font-semibold text-slate-950 shadow-[0_10px_30px_rgba(52,211,153,0.35)] transition hover:bg-emerald-300 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <ScanLine className="h-4 w-4" />
            {busy ? 'Reading plate…' : 'Capture plate'}
          </button>
        </div>
      </div>
    </div>
  )
}

export default function CheckpointPage() {
  const { api, token } = useApi()
  const { t } = useI18n()
  const [plate, setPlate] = useState('')
  const [result, setResult] = useState<any>(null)
  const [workspace, setWorkspace] = useState<any>(null)
  const [alerts, setAlerts] = useState<CheckpointAlert[]>([])
  const [error, setError] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const [capturing, setCapturing] = useState(false)
  const [photoUrl, setPhotoUrl] = useState<string | null>(null)
  const [monitor, setMonitor] = useState<Monitor | null>(null)
  const [videoTime, setVideoTime] = useState(0)
  const [videoError, setVideoError] = useState(false)
  const [due, setDue] = useState<{ vehicles: DueVehicle[]; since: number }>({ vehicles: [], since: 0 })

  const monitorVideoRef = useRef<HTMLVideoElement>(null)
  const monitorRef = useRef<Monitor | null>(null)
  const eventsRef = useRef<TrafficEvent[]>([])
  const playbackRef = useRef<PlaybackState>(newPlaybackState())
  const lookupCache = useRef(new Map<string, { vehicle: any | null; at: number }>())

  // Tick once a second so the one-minute feed window expires on time.
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const body = await api<{ checkpoints: Array<{ id: string }> }>('/checkpoints')
      const first = body.checkpoints[0]
      if (!first || cancelled) return
      const desk = await api<{ checkpoint: any; cameras: any[]; alerts: CheckpointAlert[] }>(`/checkpoints/${first.id}/workspace`)
      if (cancelled) return
      setWorkspace(desk)
      setAlerts(desk.alerts || [])
    })().catch((err) => {
      if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load checkpoint')
    })
    return () => {
      cancelled = true
    }
  }, [api])

  // Tax-due vehicles from the registry, refreshed now and then so payments drop off.
  const checkpointId: string | undefined = workspace?.checkpoint?.id
  useEffect(() => {
    if (!checkpointId) return
    let cancelled = false
    const load = () =>
      api<{ vehicles: DueVehicle[] }>(`/checkpoints/${checkpointId}/tax-due`)
        .then((body) => {
          if (!cancelled) setDue((current) => ({ vehicles: body.vehicles, since: current.since || Date.now() }))
        })
        .catch(() => undefined) // keep the last list; the next reload tries again
    void load()
    const id = window.setInterval(load, DUE_RELOAD_MS)
    return () => {
      cancelled = true
      window.clearInterval(id)
    }
  }, [api, checkpointId])

  // Pick the first assigned camera that has recorded traffic events and play its monitoring video.
  useEffect(() => {
    const cameras: any[] = workspace?.cameras ?? []
    if (!cameras.length) return
    let cancelled = false
    ;(async () => {
      for (const cam of cameras) {
        try {
          const body = await api<{ sources: Array<{ sceneId: string; events: number }>; events: TrafficEvent[] }>(
            `/cameras/${cam.id}/traffic-events`,
          )
          const source = body.sources.find((s) => s.events > 0)
          if (cancelled) return
          if (source && body.events.length) {
            const next: Monitor = {
              cameraId: cam.id,
              cameraName: cam.name || cam.id,
              sceneId: source.sceneId,
              eventCount: body.events.length,
            }
            monitorRef.current = next
            eventsRef.current = body.events
            playbackRef.current = newPlaybackState()
            setMonitor(next)
            return
          }
        } catch {
          // Try the next camera.
        }
      }
      if (!cancelled) setMonitor(null)
    })()
    return () => {
      cancelled = true
    }
  }, [api, workspace])

  function pushAlert(incoming: CheckpointAlert) {
    setAlerts((current) => {
      const key = alertKey(incoming)
      return [incoming, ...current.filter((row) => alertKey(row) !== key)].slice(0, 40)
    })
    toast.error(`Tax due · ${plateText(incoming) || 'Unknown plate'}`, {
      description: [
        incoming.color ? `Colour ${incoming.color}` : null,
        incoming.category ? categoryLabel(incoming.category) : null,
        incoming.ownerName ? `Owner ${incoming.ownerName}` : null,
        'Reminder only — not a violation',
      ]
        .filter(Boolean)
        .join(' · '),
      duration: 6_000,
    })
  }

  // A monitoring event fired: check the registry. Only a RED registry status becomes a tax-due alert.
  async function checkTaxForEvent(event: TrafficEvent) {
    const camera = monitorRef.current
    const raw = String(event.plateNumber || '')
    const key = normalizePlate(raw)
    if (!camera || !key) return
    const cached = lookupCache.current.get(key)
    let vehicle: any | null
    if (cached && Date.now() - cached.at < LOOKUP_TTL_MS) {
      vehicle = cached.vehicle
    } else {
      try {
        const body = await api<{ found: boolean; vehicle: any | null }>(`/vehicles/lookup?plate=${encodeURIComponent(raw)}`)
        vehicle = body.found ? body.vehicle : null
      } catch {
        vehicle = null
      }
      lookupCache.current.set(key, { vehicle, at: Date.now() })
    }
    if (!vehicle || vehicle.taxStatus !== 'RED') return
    pushAlert({
      id: `traffic-${camera.sceneId}-${event.id}`,
      kind: 'tax_due',
      plate: vehicle.plate?.raw ?? raw,
      color: vehicle.color ?? null,
      category: vehicle.category ?? null,
      ownerName: vehicle.owner?.name ?? null,
      cameraId: camera.cameraId,
      cameraName: camera.cameraName,
      taxStatus: 'RED',
      source: 'recorded',
      at: new Date().toISOString(),
      videoTimestamp: event.timestamp,
      vehicleId: vehicle.id ?? null,
      seenAt: Date.now(),
    })
  }

  function onMonitorTime() {
    const video = monitorVideoRef.current
    if (!video) return
    setVideoTime(video.currentTime)
    if (video.paused) return
    const step = advancePlayback(eventsRef.current, playbackRef.current, video.currentTime)
    playbackRef.current = step.state
    for (const event of step.fire) {
      if (event.plateNumber) void checkTaxForEvent(event)
    }
  }

  useSocket((event) => {
    if (event.type !== 'alerts' && event.type !== 'tax-alerts' && event.type !== 'detections') return
    const payload = event.payload as CheckpointAlert
    if (!payload) return
    const incoming: CheckpointAlert = {
      ...payload,
      kind: payload.kind || (event.type === 'tax-alerts' || payload.taxStatus === 'RED' ? 'tax_due' : 'detection'),
      seenAt: Date.now(),
    }
    if (isTaxDueAlert(incoming)) {
      pushAlert(incoming)
    } else {
      setAlerts((current) => [incoming, ...current.filter((row) => alertKey(row) !== alertKey(incoming))].slice(0, 40))
    }
  })

  async function search(event?: FormEvent, next = plate) {
    event?.preventDefault()
    setError('')
    if (!normalizePlate(next)) {
      setResult(null)
      return
    }
    try {
      const body = await api<any>(`/vehicles/lookup?plate=${encodeURIComponent(next)}`)
      setResult(body)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed')
    }
  }

  // Search as the plate is typed (short delay), so the profile appears without pressing Enter.
  useEffect(() => {
    if (!normalizePlate(plate)) return
    const id = window.setTimeout(() => void search(undefined, plate), 350)
    return () => window.clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plate])

  function selectPlate(raw: string) {
    const clean = raw.toUpperCase()
    setPlate(clean)
    void search(undefined, clean)
  }

  const taxFeed = useMemo(() => alerts.filter((row) => isTaxDueAlert(row) && isFresh(row, now)), [alerts, now])

  // One registry plate per minute; a plate already on the live feed is not repeated.
  const turn = due.vehicles.length ? Math.floor(Math.max(0, now - due.since) / DUE_ROTATE_MS) % due.vehicles.length : 0
  const candidate = due.vehicles[turn]
  const dueNow =
    candidate && !taxFeed.some((row) => normalizePlate(plateText(row)) === normalizePlate(candidate.plate)) ? candidate : null
  const secondsLeft = 60 - Math.floor((Math.max(0, now - due.since) % DUE_ROTATE_MS) / 1000)

  // Profile for the plate in the search box. Hidden when the search is empty.
  const key = normalizePlate(plate)
  const registryVehicle = result?.found && normalizePlate(result.vehicle?.plate?.raw) === key ? result.vehicle : null
  const photoVehicleId: string | null = registryVehicle?.hasImage ? String(registryVehicle.id) : null

  // Registry photo for the avatar. Fetched with the session token, shown as a blob URL.
  useEffect(() => {
    if (!photoVehicleId || !token) {
      setPhotoUrl(null)
      return
    }
    let objectUrl: string | null = null
    let cancelled = false
    fetch(`${API}/vehicles/${photoVehicleId}/photo`, { headers: { Authorization: `Bearer ${token}` } })
      .then((response) => (response.ok ? response.blob() : null))
      .then((blob) => {
        if (cancelled || !blob) return
        objectUrl = URL.createObjectURL(blob)
        setPhotoUrl(objectUrl)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      setPhotoUrl(null)
    }
  }, [photoVehicleId, token])
  const feedAlert = key ? taxFeed.find((row) => normalizePlate(plateText(row)) === key) ?? null : null
  const historyAlert = key ? alerts.find((row) => isTaxDueAlert(row) && normalizePlate(plateText(row)) === key) ?? null : null
  const profileAlert = feedAlert ?? historyAlert
  const profileColour = registryVehicle?.color ?? profileAlert?.color ?? null
  const profileCategory = registryVehicle?.category ?? profileAlert?.category ?? null
  const taxStatus = registryVehicle?.taxStatus ?? profileAlert?.taxStatus ?? null
  const showProfile = key.length > 0
  // Lookup for the typed plate has not come back yet.
  const profileLoading = showProfile && !error && normalizePlate(result?.plate) !== key
  const notInRegistry = Boolean(result && result.found === false && key)

  const taxTone =
    taxStatus === 'RED'
      ? { label: 'Tax due', frame: 'border-rose-500 shadow-[0_0_0_6px_rgba(244,63,94,0.22),0_20px_40px_-12px_rgba(244,63,94,0.5)]', text: 'text-rose-300' }
      : taxStatus === 'GREEN'
        ? { label: 'Tax valid', frame: 'border-emerald-400 shadow-[0_0_0_6px_rgba(52,211,153,0.22),0_20px_40px_-12px_rgba(52,211,153,0.5)]', text: 'text-emerald-300' }
        : { label: 'Tax not checked', frame: 'border-white/30 shadow-[0_20px_40px_-12px_rgba(0,0,0,0.5)]', text: 'text-slate-300' }

  return (
    <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#8B8F96]">Checkpoint desk</p>
          <h1 className="mt-1 font-serif text-3xl tracking-tight text-[#111827] sm:text-4xl">
            {workspace?.checkpoint?.name || t('nav.checkpoints')}
          </h1>
          <p className="mt-1 max-w-xl text-sm text-[#6b7280]">
            Tax-due plates from the monitoring video stay on the feed for one minute. Registry tax-due plates take turns, one per minute.
          </p>
        </div>
        <div className="flex items-center gap-2 rounded-full border border-[#E5E7EB] bg-white px-3 py-1.5 text-xs font-medium text-[#374151] shadow-sm">
          <Radio className="h-3.5 w-3.5 text-emerald-600" />
          Live alerts
          <span className="rounded-full bg-rose-50 px-2 py-0.5 font-semibold text-rose-700">
            {taxFeed.filter((row) => !row.read).length} tax due
          </span>
        </div>
      </header>

      {error ? <p className="rounded-2xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p> : null}

      {showProfile && profileLoading ? <ProfileSkeleton /> : null}
      {showProfile && !profileLoading ? (
        <section className="overflow-hidden rounded-[28px] bg-white shadow-[0_30px_60px_-24px_rgba(15,23,42,0.35)] ring-1 ring-slate-900/5">
          <div className="grid lg:grid-cols-[340px_1fr]">
            <div
              className="relative flex flex-col items-center justify-center gap-6 overflow-hidden px-8 py-10 text-white"
              style={{ background: `radial-gradient(120% 90% at 20% 0%, ${colourHex(profileColour)} 0%, #0b1220 78%)` }}
            >
              <div className="pointer-events-none absolute inset-0 opacity-[0.10] [background-image:radial-gradient(#fff_1px,transparent_1px)] [background-size:16px_16px]" />
              <div className="pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full bg-white/10 blur-2xl" />
              <div className={`relative flex h-44 w-44 items-center justify-center overflow-hidden rounded-full border-[4px] bg-white/[0.07] backdrop-blur ${taxTone.frame}`}>
                {photoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={photoUrl} alt={`Registered vehicle ${plateText(profileAlert) || registryVehicle?.plate?.raw || key}`} className="h-full w-full object-cover" />
                ) : (
                  <VehicleSilhouette
                    category={profileCategory}
                    colour={profileColour}
                    className="h-full w-full p-6 drop-shadow-[0_14px_18px_rgba(0,0,0,0.5)]"
                  />
                )}
              </div>
              <p className={`relative text-sm font-semibold uppercase tracking-[0.2em] ${taxTone.text}`}>{taxTone.label}</p>
              <div className="relative rounded-xl border-2 border-slate-900 bg-white px-5 py-2 font-mono text-3xl font-bold tracking-[0.22em] text-slate-900 shadow-[0_10px_24px_rgba(0,0,0,0.4)]">
                {plateText(profileAlert) || registryVehicle?.plate?.raw || key}
              </div>
            </div>

            <div className="flex flex-col gap-6 p-6 sm:p-8">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-400">Vehicle profile</p>
                  <h2 className="mt-1 text-2xl font-semibold text-slate-900">
                    {registryVehicle?.owner?.name || profileAlert?.ownerName || 'Owner not on file'}
                  </h2>
                  <p className="mt-1 text-sm text-slate-500">{NOT_A_VIOLATION}</p>
                </div>
                {registryVehicle ? <SourceBadge source={registryVehicle.source} /> : null}
              </div>

              {notInRegistry ? (
                <p className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
                  {t('detection.missingRegistry')}
                </p>
              ) : null}

              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                <Field label="Class">{profileCategory ? categoryLabel(profileCategory) : '—'}</Field>
                <Field label="Owner phone">{registryVehicle?.owner?.phone || 'Not on file'}</Field>
                <Field label="District">
                  <span className="inline-flex items-center gap-1.5">
                    <MapPin className="h-3.5 w-3.5 text-slate-400" />
                    {registryVehicle?.district || registryVehicle?.owner?.district || 'Not on file'}
                  </span>
                </Field>
                <Field label="Camera">{profileAlert?.cameraName || profileAlert?.cameraId || '—'}</Field>
                <Field label="Detected">{profileAlert ? formatWhen(profileAlert.at || profileAlert.timestamp) : '—'}</Field>
              </div>
            </div>
          </div>
        </section>
      ) : null}

      <div className="grid gap-5 xl:grid-cols-[1fr_360px]">
        <section className="space-y-5">
          <div className="rounded-3xl border border-[#E5E7EB] bg-white p-4 shadow-sm">
            <form onSubmit={(event) => search(event)} className="relative">
              <Search className="pointer-events-none absolute left-5 top-1/2 h-5 w-5 -translate-y-1/2 text-[#9CA3AF]" aria-hidden />
              <input
                id="plate-search"
                aria-label="Plate search"
                value={plate}
                onChange={(event) => {
                  const value = event.target.value.toUpperCase()
                  setPlate(value)
                  if (!normalizePlate(value)) setResult(null)
                }}
                placeholder="Search plate · MGD-4821"
                className="h-16 w-full rounded-2xl border border-[#E5E7EB] bg-[#F7F8FA] pl-14 pr-20 font-mono text-2xl tracking-[0.16em] text-[#111827] outline-none transition placeholder:font-sans placeholder:text-base placeholder:tracking-normal placeholder:text-[#9CA3AF] focus:border-[#0f172a] focus:bg-white focus:ring-4 focus:ring-[#0f172a]/10"
              />
              <button
                type="button"
                onClick={() => setCapturing(true)}
                aria-label="Capture plate with camera"
                title="Capture plate with camera"
                className="absolute right-2 top-1/2 flex h-12 w-12 -translate-y-1/2 items-center justify-center rounded-xl bg-[#0f172a] text-white shadow-sm transition hover:bg-[#1e293b]"
              >
                <Camera className="h-5 w-5" aria-hidden />
              </button>
            </form>
          </div>

          {!workspace && !error ? (
            <>
              <VideoBlockSkeleton />
              <div className="rounded-3xl border border-[#E5E7EB] bg-white py-2">
                <ListSkeleton rows={2} />
              </div>
            </>
          ) : null}

          {monitor ? (
            <section className="overflow-hidden rounded-3xl bg-slate-950 shadow-sm ring-1 ring-slate-900/10">
              <div className="relative aspect-video bg-black">
                {videoError ? (
                  <div className="absolute inset-0 flex items-center justify-center text-sm text-slate-400">
                    Monitoring video not available for {monitor.cameraName}.
                  </div>
                ) : (
                  <video
                    ref={monitorVideoRef}
                    src={token ? visionPlaybackUrl(monitor.sceneId, token, 'playback') : undefined}
                    className="h-full w-full object-contain"
                    autoPlay
                    loop
                    muted
                    playsInline
                    onTimeUpdate={onMonitorTime}
                    onError={() => setVideoError(true)}
                  />
                )}
                <span className="absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-full bg-black/60 px-2.5 py-1 text-[11px] font-semibold text-white backdrop-blur">
                  <Film className="h-3 w-3" />
                  Recorded · {monitor.cameraName}
                </span>
                <span className="absolute right-3 top-3 rounded-full bg-black/60 px-2.5 py-1 font-mono text-[11px] text-white backdrop-blur">
                  {fmtClock(videoTime)}
                </span>
              </div>
              <div className="flex items-center justify-between px-5 py-3 text-xs text-slate-400">
                <span>{monitor.eventCount} timestamped plate events</span>
                <span>Detections do not establish a violation</span>
              </div>
            </section>
          ) : null}

          {(workspace?.cameras ?? []).length ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {(workspace?.cameras ?? []).map((camera: any) => {
                const offline = camera.connectionStatus === 'offline'
                return (
                  <article key={camera.id} className="flex items-center gap-3 rounded-2xl border border-[#E5E7EB] bg-white p-4 shadow-sm">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0f172a] text-white">
                      <Camera className="h-4 w-4" aria-hidden />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-semibold text-[#111827]">{camera.name}</span>
                        <SourceBadge source={camera.feedType} />
                      </div>
                      <p className="mt-1 flex items-center gap-1.5 text-xs text-[#6b7280]">
                        <span className={`h-1.5 w-1.5 rounded-full ${offline ? 'bg-rose-500' : 'bg-emerald-500'}`} />
                        <span className={offline ? 'text-rose-600' : 'text-emerald-700'}>
                          {offline ? t('camera.outage') : camera.connectionStatus}
                        </span>
                        <span className="text-[#9CA3AF]">· {camera.lastSuccessfulConnection || '—'}</span>
                      </p>
                    </div>
                  </article>
                )
              })}
            </div>
          ) : null}
        </section>

        <aside className="space-y-4">
          <div className="overflow-hidden rounded-3xl border border-[#E5E7EB] bg-white shadow-sm">
            <div className="flex items-center justify-between border-b border-[#E5E7EB] px-4 py-3">
              <div className="flex items-center gap-2">
                <Bell className="h-4 w-4 text-rose-600" />
                <h2 className="text-sm font-semibold text-[#111827]">Tax due · last minute</h2>
              </div>
              <span className="rounded-full bg-rose-50 px-2 py-0.5 text-xs font-semibold text-rose-700">{taxFeed.length + (dueNow ? 1 : 0)}</span>
            </div>
            <ul className="max-h-[620px] divide-y divide-[#F3F4F6] overflow-y-auto">
              {taxFeed.map((alert) => {
                const p = plateText(alert)
                const active = key && normalizePlate(p) === key
                return (
                  <li key={alertKey(alert)}>
                    <button
                      type="button"
                      className={`flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-[#FFF5F5] ${active ? 'bg-rose-50' : ''} ${alert.read ? 'opacity-60' : ''}`}
                      onClick={() => selectPlate(p)}
                    >
                      <MiniAvatar category={alert.category} colour={alert.color} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-mono text-[15px] font-semibold tracking-[0.12em] text-[#111827]">{p || alert.title || 'Alert'}</p>
                        <p className="mt-0.5 truncate text-xs text-[#6b7280]">
                          {[alert.color, alert.category ? categoryLabel(alert.category) : null, alert.ownerName]
                            .filter(Boolean)
                            .join(' · ') || 'Tax reminder'}
                        </p>
                        {alert.videoTimestamp !== undefined ? (
                          <p className="mt-0.5 font-mono text-[11px] text-[#9CA3AF]">Video {fmtClock(alert.videoTimestamp)}</p>
                        ) : null}
                      </div>
                      {!alert.read ? <span className="h-2 w-2 shrink-0 rounded-full bg-rose-500" /> : null}
                    </button>
                  </li>
                )
              })}
              {dueNow ? (
                <li key={`due-${dueNow.id}`}>
                  <button
                    type="button"
                    className={`flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-[#FFF5F5] ${key === normalizePlate(dueNow.plate) ? 'bg-rose-50' : ''}`}
                    onClick={() => selectPlate(dueNow.plate)}
                  >
                    <MiniAvatar category={dueNow.category} colour={dueNow.color} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-mono text-[15px] font-semibold tracking-[0.12em] text-[#111827]">{dueNow.plate}</p>
                      <p className="mt-0.5 truncate text-xs text-[#6b7280]">
                        {[dueNow.color, dueNow.category ? categoryLabel(dueNow.category) : null, dueNow.ownerName]
                          .filter(Boolean)
                          .join(' · ') || 'Tax reminder'}
                      </p>
                      <p className="mt-0.5 text-[11px] text-[#9CA3AF]">
                        From the registry, not a camera sighting
                        {due.vehicles.length > 1 ? ` · ${turn + 1} of ${due.vehicles.length} · next in ${secondsLeft}s` : ''}
                      </p>
                    </div>
                  </button>
                </li>
              ) : null}
              {!taxFeed.length && !dueNow && !error && !due.since ? (
                <li>
                  <ListSkeleton rows={3} />
                </li>
              ) : !taxFeed.length && !dueNow ? (
                <li className="px-4 py-8 text-center text-sm text-[#9CA3AF]">No tax-due plates.</li>
              ) : null}
            </ul>
          </div>
        </aside>
      </div>

      {capturing ? (
        <PlateCaptureDialog
          onCapture={(captured) => selectPlate(captured)}
          onClose={() => setCapturing(false)}
        />
      ) : null}
    </div>
  )
}
