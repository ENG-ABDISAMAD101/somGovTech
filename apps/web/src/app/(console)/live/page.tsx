'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Camera,
  Loader2,
  RefreshCw,
  ScanLine,
  VideoOff,
} from 'lucide-react'
import { toast } from 'sonner'
import { VEHICLE_CATEGORY_LABELS } from '@somgov/shared'
import { useApi } from '@/lib/auth'

type LookupVehicle = {
  id: string
  plate?: { raw?: string; normalized?: string }
  category?: string
  color?: string | null
  district?: string
  taxStatus?: 'GREEN' | 'RED' | 'GRAY'
  hasImage?: boolean
  owner?: { name?: string; phone?: string | null } | null
  status?: string
}

type BBox = { x: number; y: number; w: number; h: number }

type CvDetection = {
  plate: string
  ocrConfidence: number
  bbox: BBox
  note?: string
  found?: boolean
  vehicle?: LookupVehicle | null
  taxStatus?: 'GREEN' | 'RED' | 'GRAY' | null
}

type TrackLock = {
  id: string
  plate: string
  bbox: BBox
  confidence: number
  lastSeen: number
  vehicle: LookupVehicle | null
  found: boolean
  lookingUp: boolean
  cropUrl: string | null
}

const SCAN_INTERVAL_MS = 380
const UPLOAD_JPEG_QUALITY = 0.55
const UPLOAD_MAX_EDGE = 560
const TRACK_TTL_MS = 2600
const MISS_COOLDOWN_MS = 6_000
const HIGH_CONF_CONFIRM = 0.55
const VOTE_WINDOW_MS = 1800
const AUTO_CONFIRM_VOTES = 1

function categoryLabel(value?: string) {
  if (!value) return 'Vehicle'
  return VEHICLE_CATEGORY_LABELS[value as keyof typeof VEHICLE_CATEGORY_LABELS] ?? value
}

function taxTone(status?: string): 'green' | 'red' | 'gray' {
  if (status === 'GREEN') return 'green'
  if (status === 'RED') return 'red'
  return 'gray'
}

function taxLabel(status?: string) {
  if (status === 'GREEN') return 'TAX PAID'
  if (status === 'RED') return 'TAX DUE'
  return 'TAX UNKNOWN'
}

function normalizePlateCandidate(raw: string) {
  return raw
    .toUpperCase()
    .replace(/[|İ]/g, 'I')
    .replace(/[€£$]/g, 'E')
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 12)
}

function charRuns(plate: string) {
  if (!plate) return [] as string[]
  const runs = [plate[0]]
  for (let i = 1; i < plate.length; i++) {
    const prev = runs[runs.length - 1]
    const same = /[A-Z]/.test(plate[i]) === /[A-Z]/.test(prev[prev.length - 1])
    if (same) runs[runs.length - 1] += plate[i]
    else runs.push(plate[i])
  }
  return runs
}

function looksLikeRealPlate(plate: string) {
  if (plate.length < 5 || plate.length > 10) return false
  if (/(.)\1{3,}/.test(plate)) return false
  const letters = (plate.match(/[A-Z]/g) || []).length
  const digits = (plate.match(/\d/g) || []).length
  if (letters < 1 || digits < 2) return false
  if (/^[A-Z]{1,4}\d{2,6}[A-Z]{0,2}$/.test(plate)) return true
  if (/^\d{2,6}[A-Z]{1,4}$/.test(plate)) return true
  if (/^[A-Z]\d[A-Z]\d{2,4}$/.test(plate)) return true
  const runs = charRuns(plate)
  if (runs.length > 4) return false
  const letterRuns = runs.filter((r) => /[A-Z]/.test(r[0])).length
  const digitRuns = runs.filter((r) => /\d/.test(r[0])).length
  if (letterRuns > 2 || digitRuns > 2) return false
  return false
}

function isStructuredPlate(plate: string) {
  return (
    /^[A-Z]{1,4}\d{2,6}[A-Z]{0,2}$/.test(plate) ||
    /^\d{2,6}[A-Z]{1,4}$/.test(plate) ||
    /^[A-Z]\d[A-Z]\d{2,4}$/.test(plate)
  )
}

function platesRelated(a: string, b: string) {
  if (!a || !b) return false
  if (a === b) return true
  if (a.includes(b) || b.includes(a)) return Math.abs(a.length - b.length) <= 2
  if (Math.abs(a.length - b.length) > 2) return false
  let miss = 0
  const max = Math.max(a.length, b.length)
  const min = Math.min(a.length, b.length)
  for (let i = 0; i < min; i++) {
    if (a[i] !== b[i]) miss += 1
    if (miss > 1) return false
  }
  return miss + (max - min) <= 1
}

function preferFullerPlate(a: string, b: string) {
  if (a.includes(b) && a.length > b.length) return a
  if (b.includes(a) && b.length > a.length) return b
  const letters = (p: string) => (p.match(/[A-Z]/g) || []).length
  if (letters(a) !== letters(b)) return letters(a) > letters(b) ? a : b
  return a.length >= b.length ? a : b
}

function iou(a: BBox, b: BBox) {
  const ax2 = a.x + a.w
  const ay2 = a.y + a.h
  const bx2 = b.x + b.w
  const by2 = b.y + b.h
  const ix1 = Math.max(a.x, b.x)
  const iy1 = Math.max(a.y, b.y)
  const ix2 = Math.min(ax2, bx2)
  const iy2 = Math.min(ay2, by2)
  const iw = Math.max(0, ix2 - ix1)
  const ih = Math.max(0, iy2 - iy1)
  const inter = iw * ih
  if (inter <= 0) return 0
  return inter / (a.w * a.h + b.w * b.h - inter)
}

function smoothBbox(prev: BBox, next: BBox, alpha = 0.55): BBox {
  return {
    x: prev.x * (1 - alpha) + next.x * alpha,
    y: prev.y * (1 - alpha) + next.y * alpha,
    w: prev.w * (1 - alpha) + next.w * alpha,
    h: prev.h * (1 - alpha) + next.h * alpha,
  }
}

function formatPlateDisplay(plate: string) {
  // Soft spacing for HUD readability (MGD4821 → MGD 4821, M3L91 stays)
  if (/^[A-Z]{2,4}\d{3,6}$/.test(plate)) {
    const letters = plate.match(/^[A-Z]+/)?.[0] || ''
    return `${letters} ${plate.slice(letters.length)}`
  }
  return plate
}

function isPlayAbort(err: unknown) {
  if (!err || typeof err !== 'object') return false
  const name = 'name' in err ? String((err as { name?: string }).name) : ''
  const message = 'message' in err ? String((err as { message?: string }).message) : ''
  return name === 'AbortError' || /interrupted by a new load request/i.test(message)
}

function prepareFullFrame(source: HTMLCanvasElement) {
  const longEdge = Math.max(source.width, source.height, 1)
  const scale = Math.min(1, UPLOAD_MAX_EDGE / longEdge)
  const out = document.createElement('canvas')
  out.width = Math.max(1, Math.floor(source.width * scale))
  out.height = Math.max(1, Math.floor(source.height * scale))
  const ctx = out.getContext('2d')
  if (!ctx) return source
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, 0, 0, out.width, out.height)
  return out
}

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality = 0.92): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) reject(new Error('Could not encode frame'))
      else resolve(blob)
    }, 'image/jpeg', quality)
  })
}

function cropPlatePreview(source: HTMLCanvasElement, bbox: BBox): string | null {
  const pad = 0.08
  const x = Math.max(0, Math.floor((bbox.x - pad * bbox.w) * source.width))
  const y = Math.max(0, Math.floor((bbox.y - pad * bbox.h) * source.height))
  const w = Math.min(source.width - x, Math.floor(bbox.w * (1 + pad * 2) * source.width))
  const h = Math.min(source.height - y, Math.floor(bbox.h * (1 + pad * 2) * source.height))
  if (w < 8 || h < 8) return null
  const crop = document.createElement('canvas')
  crop.width = Math.min(220, w)
  crop.height = Math.max(28, Math.round((crop.width * h) / w))
  const ctx = crop.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(source, x, y, w, h, 0, 0, crop.width, crop.height)
  try {
    return crop.toDataURL('image/jpeg', 0.7)
  } catch {
    return null
  }
}

type PlateVote = { plate: string; conf: number; at: number }

function confirmPlateFromVotes(votes: PlateVote[]): { plate: string; conf: number } | null {
  const now = Date.now()
  const live = votes.filter((v) => now - v.at <= VOTE_WINDOW_MS)
  if (!live.length) return null
  const groups: { plate: string; conf: number; votes: number }[] = []
  for (const read of live) {
    const existing = groups.find((g) => platesRelated(g.plate, read.plate))
    if (existing) {
      existing.plate = preferFullerPlate(existing.plate, read.plate)
      existing.conf = Math.max(existing.conf, read.conf)
      existing.votes += 1
    } else {
      groups.push({ plate: read.plate, conf: read.conf, votes: 1 })
    }
  }
  groups.sort((a, b) => b.votes - a.votes || b.conf - a.conf || b.plate.length - a.plate.length)
  const top = groups[0]
  if (!top || !looksLikeRealPlate(top.plate) || !isStructuredPlate(top.plate)) return null
  if (top.votes >= AUTO_CONFIRM_VOTES) return top
  if (top.votes >= 1 && top.conf >= HIGH_CONF_CONFIRM * 100 && /^[A-Z]{1,4}\d{2,6}[A-Z]{0,2}$/.test(top.plate)) {
    return top
  }
  return null
}

function PlateHud({ track }: { track: TrackLock }) {
  const tone = taxTone(track.vehicle?.taxStatus)
  const border =
    tone === 'green'
      ? 'border-emerald-400 shadow-[0_0_0_1px_rgba(52,211,153,0.35),0_12px_40px_rgba(0,0,0,0.45)]'
      : tone === 'red'
        ? 'border-rose-400 shadow-[0_0_0_1px_rgba(251,113,133,0.4),0_12px_40px_rgba(0,0,0,0.45)]'
        : 'border-sky-300/80 shadow-[0_0_0_1px_rgba(125,211,252,0.35),0_12px_40px_rgba(0,0,0,0.45)]'
  const accent =
    tone === 'green' ? 'text-emerald-300' : tone === 'red' ? 'text-rose-300' : 'text-sky-200'
  const plateBox =
    tone === 'green'
      ? 'border-emerald-400/80'
      : tone === 'red'
        ? 'border-rose-400/80'
        : 'border-sky-300/70'

  // Anchor HUD above the plate bbox; clamp into viewport
  const centerX = (track.bbox.x + track.bbox.w / 2) * 100
  const topY = Math.max(4, track.bbox.y * 100 - 2)
  const when = new Date(track.lastSeen)

  return (
    <div
      className="pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-full"
      style={{ left: `${centerX}%`, top: `${topY}%` }}
    >
      <div
        className={`flex min-w-[220px] max-w-[280px] overflow-hidden rounded-md border bg-black/55 backdrop-blur-md ${border}`}
      >
        <div className={`relative w-[42%] shrink-0 border-r ${plateBox} bg-black/40`}>
          {track.cropUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={track.cropUrl} alt="" className="h-full min-h-[64px] w-full object-cover" />
          ) : (
            <div className="flex h-full min-h-[64px] items-center justify-center px-2 font-mono text-[13px] font-semibold tracking-[0.14em] text-white">
              {formatPlateDisplay(track.plate)}
            </div>
          )}
          <div className={`pointer-events-none absolute inset-0 ring-1 ring-inset ${plateBox}`} />
        </div>
        <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 px-2.5 py-2">
          <p className={`text-[9px] font-semibold uppercase tracking-[0.16em] ${accent}`}>
            {track.lookingUp ? 'Looking up…' : track.found ? 'License plate detected' : 'Reading…'}
          </p>
          <p className="truncate font-mono text-[15px] font-semibold tracking-[0.12em] text-white">
            {formatPlateDisplay(track.plate)}
          </p>
          {track.found && track.vehicle ? (
            <>
              <p className={`text-[10px] font-semibold uppercase tracking-[0.12em] ${accent}`}>
                {taxLabel(track.vehicle.taxStatus)}
                {tone === 'red' ? ' · alert sent' : ''}
              </p>
              <p className="truncate text-[10px] text-white/65">
                {categoryLabel(track.vehicle.category)}
                {track.vehicle.color ? ` · ${track.vehicle.color}` : ''}
                {track.vehicle.district ? ` · ${track.vehicle.district}` : ''}
              </p>
            </>
          ) : (
            <p className="text-[10px] text-white/55">
              {when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
            </p>
          )}
        </div>
      </div>
      {/* Leader line down to plate */}
      <div className="mx-auto h-5 w-px bg-gradient-to-b from-white/70 to-transparent" />
      {/* Plate lock rectangle */}
      <div
        className={`absolute left-1/2 top-full h-0 w-0 -translate-x-1/2`}
        aria-hidden
      />
    </div>
  )
}

function PlateLockBox({ track }: { track: TrackLock }) {
  const tone = taxTone(track.vehicle?.taxStatus)
  const ring =
    tone === 'green'
      ? 'border-emerald-400 shadow-[0_0_18px_rgba(52,211,153,0.45)]'
      : tone === 'red'
        ? 'border-rose-400 shadow-[0_0_18px_rgba(251,113,133,0.45)]'
        : 'border-sky-300 shadow-[0_0_14px_rgba(125,211,252,0.35)]'
  return (
    <div
      className={`pointer-events-none absolute z-10 rounded-sm border-2 ${ring} ${
        tone === 'green' ? 'bg-emerald-400/10' : tone === 'red' ? 'bg-rose-400/10' : 'bg-sky-400/10'
      }`}
      style={{
        left: `${track.bbox.x * 100}%`,
        top: `${track.bbox.y * 100}%`,
        width: `${track.bbox.w * 100}%`,
        height: `${track.bbox.h * 100}%`,
      }}
    />
  )
}

export default function LiveCameraPage() {
  const { api } = useApi()
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const captureCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const startIdRef = useRef(0)
  const scanFrameRef = useRef<(opts?: { quiet?: boolean }) => Promise<void>>(async () => undefined)
  const busyRef = useRef(false)
  const tracksRef = useRef<Map<string, TrackLock>>(new Map())
  const votesByKeyRef = useRef<Map<string, PlateVote[]>>(new Map())
  const missedPlatesRef = useRef<Map<string, number>>(new Map())
  const abortRef = useRef<AbortController | null>(null)
  const scanGenRef = useRef(0)
  const pendingScanRef = useRef(false)

  const [ready, setReady] = useState(false)
  const [cameraError, setCameraError] = useState<string | null>(null)
  const [scanning, setScanning] = useState(false)
  const [autoScan, setAutoScan] = useState(true)
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment')
  const [tracks, setTracks] = useState<TrackLock[]>([])
  const [statusHint, setStatusHint] = useState('watching…')
  const [locationLabel, setLocationLabel] = useState('Mogadishu')

  const publishTracks = useCallback(() => {
    const now = Date.now()
    for (const [key, track] of tracksRef.current) {
      if (now - track.lastSeen > TRACK_TTL_MS) tracksRef.current.delete(key)
    }
    setTracks(Array.from(tracksRef.current.values()))
  }, [])

  const stopStreamOnly = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
  }, [])

  const startCamera = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera API not available in this browser')
      setReady(false)
      return
    }

    const startId = ++startIdRef.current
    setCameraError(null)
    setReady(false)
    stopStreamOnly()

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      })

      if (startId !== startIdRef.current) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }

      streamRef.current = stream
      const video = videoRef.current
      if (!video) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }

      video.srcObject = stream
      video.muted = true
      video.playsInline = true

      try {
        await video.play()
      } catch (err) {
        if (isPlayAbort(err) || startId !== startIdRef.current) return
        throw err
      }

      if (startId !== startIdRef.current) return
      setReady(true)
      setCameraError(null)
    } catch (err) {
      if (startId !== startIdRef.current || isPlayAbort(err)) return
      stopStreamOnly()
      setCameraError(err instanceof Error ? err.message : 'Camera permission denied')
      setReady(false)
    }
  }, [facingMode, stopStreamOnly])

  useEffect(() => {
    void startCamera()
    return () => {
      startIdRef.current += 1
      stopStreamOnly()
      const video = videoRef.current
      if (video) video.srcObject = null
    }
  }, [startCamera, stopStreamOnly])

  useEffect(() => {
    if (!navigator.geolocation) return
    navigator.geolocation.getCurrentPosition(
      () => setLocationLabel('Device location'),
      () => setLocationLabel('Mogadishu'),
      { enableHighAccuracy: true, timeout: 8000 },
    )
  }, [])

  // Drop stale HUD locks even when OCR is quiet
  useEffect(() => {
    const id = window.setInterval(() => publishTracks(), 400)
    return () => window.clearInterval(id)
  }, [publishTracks])

  const upsertDetection = useCallback(
    (det: CvDetection, frame: HTMLCanvasElement) => {
      const plate = normalizePlateCandidate(det.plate)
      if (!looksLikeRealPlate(plate)) return

      // Registry came with OCR — unregistered stays invisible
      if (det.found === false || (!det.vehicle && det.found !== true)) {
        const missedAt = missedPlatesRef.current.get(plate)
        if (!missedAt || Date.now() - missedAt > MISS_COOLDOWN_MS) {
          missedPlatesRef.current.set(plate, Date.now())
        }
        // Drop any provisional HUD for this plate
        for (const [key, row] of tracksRef.current) {
          if (platesRelated(row.plate, plate) && !row.found) tracksRef.current.delete(key)
        }
        publishTracks()
        return
      }

      // Only show when vehicle+tax arrived in the same OCR response
      if (!det.vehicle) return

      const confPct = Math.round((det.ocrConfidence || 0) * 100)
      const now = Date.now()
      const voteKey =
        [...tracksRef.current.values()].find(
          (t) => platesRelated(t.plate, plate) || iou(t.bbox, det.bbox) > 0.25,
        )?.id || plate

      const votes = [
        ...(votesByKeyRef.current.get(voteKey) || []).filter((v) => now - v.at <= VOTE_WINDOW_MS),
        { plate, conf: confPct, at: now },
      ].slice(-6)
      votesByKeyRef.current.set(voteKey, votes)

      // Matched registry + structured plate → lock immediately (plate+tax together)
      const registryLock =
        Boolean(det.vehicle) &&
        isStructuredPlate(plate) &&
        (det.ocrConfidence >= HIGH_CONF_CONFIRM || confPct >= 55)
      const confirmed = registryLock
        ? { plate, conf: Math.max(confPct, 70) }
        : confirmPlateFromVotes(votes)
      if (!confirmed) {
        setStatusHint('watching…')
        return
      }

      const displayPlate =
        det.vehicle.plate?.raw ||
        det.vehicle.plate?.normalized ||
        confirmed.plate
      const vehicle: LookupVehicle = {
        ...det.vehicle,
        taxStatus: det.taxStatus || det.vehicle.taxStatus,
      }

      let track =
        [...tracksRef.current.values()].find(
          (t) => platesRelated(t.plate, displayPlate) || iou(t.bbox, det.bbox) > 0.28,
        ) || null

      const cropUrl = cropPlatePreview(frame, det.bbox)
      if (!track) {
        track = {
          id: displayPlate,
          plate: displayPlate,
          bbox: det.bbox,
          confidence: confirmed.conf / 100,
          lastSeen: now,
          vehicle,
          found: true,
          lookingUp: false,
          cropUrl,
        }
        tracksRef.current.set(track.id, track)
      } else {
        track.plate = preferFullerPlate(track.plate, displayPlate)
        track.bbox = smoothBbox(track.bbox, det.bbox)
        track.confidence = Math.max(track.confidence, confirmed.conf / 100)
        track.lastSeen = now
        track.vehicle = vehicle
        track.found = true
        track.lookingUp = false
        if (cropUrl) track.cropUrl = cropUrl
        if (track.id !== displayPlate) {
          tracksRef.current.delete(track.id)
          track.id = displayPlate
          tracksRef.current.set(displayPlate, track)
        }
      }

      missedPlatesRef.current.delete(plate)
      publishTracks()
      setStatusHint(`${displayPlate} · ${taxLabel(vehicle.taxStatus)}`)
    },
    [publishTracks],
  )

  const scanFrame = useCallback(
    async (opts?: { quiet?: boolean }) => {
      const quiet = Boolean(opts?.quiet)
      const video = videoRef.current
      const canvas = captureCanvasRef.current
      if (!video || !canvas || !ready) {
        if (!quiet) toast.error('Open the camera first')
        return
      }
      // One in-flight OCR only — queue a follow-up with the freshest frame
      if (busyRef.current) {
        pendingScanRef.current = true
        return
      }
      const controller = new AbortController()
      abortRef.current = controller
      const gen = ++scanGenRef.current
      busyRef.current = true
      pendingScanRef.current = false
      setScanning(true)
      try {
        const w = video.videoWidth || 1280
        const h = video.videoHeight || 720
        if (w < 32 || h < 32) return
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        if (!ctx) throw new Error('Canvas unavailable')
        ctx.drawImage(video, 0, 0, w, h)

        const upload = prepareFullFrame(canvas)
        const blob = await canvasToJpegBlob(upload, UPLOAD_JPEG_QUALITY)
        if (gen !== scanGenRef.current) return
        const form = new FormData()
        form.append('frame', blob, 'live-scene.jpg')

        const cv = await api<{
          found: boolean
          plate?: string | null
          ocrConfidence?: number
          note?: string | null
          taxStatus?: 'GREEN' | 'RED' | 'GRAY' | null
          vehicle?: LookupVehicle | null
          detections?: CvDetection[]
        }>('/live/plate-ocr', {
          method: 'POST',
          body: form,
          signal: controller.signal,
        })
        if (gen !== scanGenRef.current) return

        const dets: CvDetection[] = Array.isArray(cv.detections) ? cv.detections : []
        if (!dets.length && cv.plate) {
          dets.push({
            plate: String(cv.plate),
            ocrConfidence: Number(cv.ocrConfidence || 0.7),
            bbox: { x: 0.22, y: 0.42, w: 0.56, h: 0.16 },
            found: Boolean(cv.vehicle),
            vehicle: cv.vehicle ?? null,
            taxStatus: cv.taxStatus ?? cv.vehicle?.taxStatus ?? null,
          })
        }

        if (!dets.length) {
          if (!tracksRef.current.size) setStatusHint('watching…')
          return
        }

        let matched = 0
        for (const det of dets) {
          if (!det?.plate || !det.bbox) continue
          const normalized: CvDetection = {
            plate: det.plate,
            ocrConfidence: Number(det.ocrConfidence || 0),
            bbox: {
              x: Number(det.bbox.x || 0),
              y: Number(det.bbox.y || 0),
              w: Math.max(0.04, Number(det.bbox.w || 0)),
              h: Math.max(0.03, Number(det.bbox.h || 0)),
            },
            found: det.found,
            vehicle: det.vehicle ?? null,
            taxStatus: det.taxStatus ?? det.vehicle?.taxStatus ?? null,
          }
          if (normalized.found && normalized.vehicle) matched += 1
          upsertDetection(normalized, canvas)
        }
        if (matched > 1) setStatusHint(`${matched} cars locked`)
        else if (matched === 0) setStatusHint('watching…')
      } catch (err) {
        if (controller.signal.aborted || gen !== scanGenRef.current) return
        const hint = err instanceof Error ? err.message : 'CV unavailable'
        if (/aborted|AbortError/i.test(hint)) return
        const authFail = /CV auth|Bad CV token|CV_AUTH/i.test(hint)
        const timedOut = /timeout|CV_TIMEOUT|timed out|Something went wrong/i.test(hint)
        const upstreamFail = /CV service error|CV_UPSTREAM|CV_DOWN|unreachable/i.test(hint)
        if (authFail) setStatusHint('CV auth — restart API+CV')
        else if (timedOut) setStatusHint('retrying…')
        else if (upstreamFail) setStatusHint('CV down…')
        else if (!quiet) toast.error(hint.slice(0, 120))
        else setStatusHint('retrying…')
      } finally {
        if (gen === scanGenRef.current) {
          setScanning(false)
          busyRef.current = false
          if (pendingScanRef.current) {
            pendingScanRef.current = false
            queueMicrotask(() => {
              void scanFrameRef.current({ quiet: true })
            })
          }
        }
      }
    },
    [api, ready, upsertDetection],
  )

  scanFrameRef.current = scanFrame

  useEffect(() => {
    if (!autoScan || !ready || cameraError) return
    let cancelled = false
    const run = () => {
      if (cancelled) return
      void scanFrameRef.current({ quiet: true })
    }
    const warm = window.setTimeout(run, 150)
    const id = window.setInterval(run, SCAN_INTERVAL_MS)
    return () => {
      cancelled = true
      abortRef.current?.abort()
      window.clearTimeout(warm)
      window.clearInterval(id)
    }
  }, [autoScan, ready, cameraError])

  const statusLine = useMemo(() => {
    if (cameraError) return 'Camera blocked'
    if (!ready) return 'Starting camera…'
    if (scanning) return 'Scanning scene…'
    if (autoScan) return `Live · multi-car · ${locationLabel}`
    return 'Live · paused'
  }, [autoScan, cameraError, locationLabel, ready, scanning])

  const visibleTracks = tracks.filter((t) => t.found || t.lookingUp || Date.now() - t.lastSeen < 1200)

  return (
    <div className="relative h-[100dvh] w-full overflow-hidden bg-black">
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        className={`absolute inset-0 h-full w-full object-cover ${cameraError ? 'opacity-0' : 'opacity-100'}`}
      />
      <canvas ref={captureCanvasRef} className="hidden" />

      {cameraError ? (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 px-6 text-center text-white/80">
          <VideoOff className="h-10 w-10 text-white/50" />
          <p className="text-[15px] font-medium">Camera unavailable</p>
          <p className="max-w-sm text-[13px] text-white/50">Allow camera access, then reconnect.</p>
          <button
            type="button"
            onClick={() => void startCamera()}
            className="mt-2 rounded-full bg-white px-4 py-2 text-[13px] font-semibold text-[#0f172a]"
          >
            Try again
          </button>
        </div>
      ) : null}

      {/* Multi-car locks + HUD overlays (registered plates only stay visible after lookup) */}
      {!cameraError ? (
        <div className="pointer-events-none absolute inset-0 z-20">
          {visibleTracks.map((track) => (
            <div key={track.id}>
              <PlateLockBox track={track} />
              {(track.found || track.lookingUp) && <PlateHud track={track} />}
            </div>
          ))}
        </div>
      ) : null}

      {/* Top chrome */}
      <div className="absolute left-3 right-3 top-3 z-30 flex items-start justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="rounded-full bg-black/55 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-white backdrop-blur">
            <span className="mr-2 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-[#ef4444]" />
            Live
          </div>
          <div className="max-w-[240px] truncate rounded-full bg-black/55 px-3 py-1.5 font-mono text-[11px] tracking-[0.08em] text-emerald-300/90 backdrop-blur">
            {statusHint}
          </div>
          {tracks.filter((t) => t.found).length > 0 ? (
            <div className="rounded-full bg-black/55 px-3 py-1.5 text-[11px] font-semibold text-white/80 backdrop-blur">
              {tracks.filter((t) => t.found).length} locked
            </div>
          ) : null}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={() => setAutoScan((v) => !v)}
            className={`inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-[12px] font-semibold backdrop-blur ${
              autoScan
                ? 'border-white/20 bg-white text-[#0f172a]'
                : 'border-white/20 bg-black/55 text-white'
            }`}
          >
            <ScanLine className="h-3.5 w-3.5" strokeWidth={1.85} />
            {autoScan ? 'Auto on' : 'Auto off'}
          </button>
          <button
            type="button"
            onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-white/20 bg-black/55 px-3 text-[12px] font-semibold text-white backdrop-blur"
          >
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.85} />
            Flip
          </button>
          <button
            type="button"
            onClick={() => void startCamera()}
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-white/20 bg-black/55 px-3 text-[12px] font-semibold text-white backdrop-blur"
          >
            <Camera className="h-3.5 w-3.5" strokeWidth={1.85} />
            Reconnect
          </button>
        </div>
      </div>

      {/* Bottom chrome */}
      <div className="absolute bottom-4 left-3 right-3 z-30 flex items-end justify-between gap-3">
        <div className="space-y-1">
          <p className="rounded-full bg-black/55 px-3 py-1.5 text-[12px] text-white/85 backdrop-blur">
            {statusLine}
          </p>
          <p className="px-1 text-[10px] text-white/45">
            Green = tax paid · Red = tax due · Detections do not establish a violation
          </p>
        </div>
        <button
          type="button"
          disabled={scanning || !ready || Boolean(cameraError)}
          onClick={() => void scanFrame({ quiet: false })}
          className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-white px-5 text-[13px] font-semibold text-[#0f172a] transition hover:bg-[#F8FAFC] disabled:opacity-60"
        >
          {scanning ? <Loader2 className="h-4 w-4 animate-spin" /> : <ScanLine className="h-4 w-4" />}
          Scan now
        </button>
      </div>
    </div>
  )
}
