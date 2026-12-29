'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Camera, RefreshCw, ScanLine, VideoOff } from 'lucide-react'
import { VEHICLE_CATEGORY_LABELS } from '@somgov/shared'
import { useApi } from '@/lib/auth'
import { iou, type Box, type Template } from '@/lib/plate-tracker'
import type { WorkerRequest, WorkerResponse } from '@/lib/plate-worker'

type TaxStatus = 'GREEN' | 'RED' | 'GRAY'

type LookupVehicle = {
  category?: string
  color?: string | null
  district?: string
  taxStatus?: TaxStatus
  taxSummary?: { paymentStatus?: string; totalAssessed?: number; totalVerified?: number; totalPaid?: number; outstandingBalance?: number; pendingVerificationAmount?: number } | null
  /** Set when the reading needs a person to check it. */
  review?: boolean
  owner?: { name?: string } | null
}

type PlateResponse = {
  detections?: Array<{
    plate?: string
    ocrConfidence?: number
    bbox?: Box
    vehicle?: LookupVehicle | null
    taxStatus?: TaxStatus | null
    manualReview?: boolean
    verification?: { outcome?: string }
  }>
}

type Read = { count: number; conf: number; vehicle: LookupVehicle | null }

type Track = {
  id: number
  /** Position in the small analysis frame. */
  box: Box
  /** Smoothed position that is drawn. */
  shown: Box
  vx: number
  vy: number
  template: Template
  age: number
  misses: number
  reads: Map<string, Read>
  plate: string | null
  locked: boolean
  vehicle: LookupVehicle | null
  failedReads: number
  nextReadAt: number
  bornAt: number
  /** Consecutive failed registry requests; shows SERVICE UNAVAILABLE after two. */
  serviceFailures: number
  /** When the registry data on this track was last refreshed. */
  okAt: number
}

type LastRead = { plate: string; detail: string; tone: string; crop: string | null; ms: number }

const WORK_WIDTH = 480
const LOCATE_EVERY = 3
const MAX_MISSES = 10
const MAX_DIFF = 30
const MIN_TEXTURE = 12
const REVERIFY_MS = 4000
const FULL_SCAN_AFTER_MS = 4000
/** Re-anchor boxes and refresh registry data with a full-frame read this often. */
const REANCHOR_MS = 6000
/** A plate that has not been confirmed after this long is shown as needing review instead of 'Checking…'. */
const CHECKING_GIVE_UP_MS = 5000

const TONES = { GREEN: '#34d399', RED: '#fb7185', GRAY: '#cbd5e1', unknown: '#7dd3fc' }

const AMBER = '#fbbf24'

type Label = { lines: string[]; tone: string; check: boolean }

const money = (n?: number) => (typeof n === 'number' ? String(Math.round(n * 100) / 100) : '0')

/** Compact label drawn above a plate. Uses only what the API returned for this reading. */
function describeLines(vehicle: LookupVehicle | null): Label {
  // No match is never a conclusion about registration: the demo registry is fictional and incomplete.
  if (!vehicle) return { lines: ['NO REGISTRY MATCH · UNVERIFIED'], tone: TONES.unknown, check: false }
  if (!vehicle.category && !vehicle.taxSummary && !vehicle.taxStatus) {
    return { lines: [vehicle.review ? 'NEEDS REVIEW' : 'NO REGISTRY MATCH · UNVERIFIED'], tone: vehicle.review ? AMBER : TONES.unknown, check: false }
  }
  const sum = vehicle.taxSummary
  const status = sum?.paymentStatus ?? (vehicle.taxStatus === 'GREEN' ? 'paid_verified' : vehicle.taxStatus === 'RED' ? 'unpaid' : 'no_assessment')
  const label: Record<string, string> = { paid_verified: 'FULLY PAID', partially_paid: 'PARTIALLY PAID', unpaid: 'UNPAID', paid_unverified: 'AWAITING VERIFICATION', no_assessment: 'TAX NOT ASSIGNED' }
  // Red unpaid, amber partial or awaiting verification, green fully paid, neutral not assigned.
  const tone = status === 'paid_verified' ? TONES.GREEN : status === 'unpaid' ? TONES.RED : status === 'partially_paid' || status === 'paid_unverified' ? AMBER : TONES.GRAY
  const category = VEHICLE_CATEGORY_LABELS[vehicle.category as keyof typeof VEHICLE_CATEGORY_LABELS] ?? vehicle.category
  const who = [vehicle.owner?.name, category].filter(Boolean).join(' · ')
  const lines = who ? [who] : []
  const head = (status === 'paid_verified' ? '✓ ' : '') + (label[status] ?? 'TAX NOT ASSIGNED') + (vehicle.review ? ' · NEEDS REVIEW' : '')
  if (sum && status !== 'no_assessment') {
    lines.push(head)
    lines.push(`ASSESSED ${money(sum.totalAssessed)} · PAID ${money(sum.totalVerified)} · DUE ${money(sum.outstandingBalance)}`)
  } else lines.push(head)
  return { lines, tone, check: status === 'paid_verified' }
}

function describe(vehicle: LookupVehicle | null) {
  const l = describeLines(vehicle)
  return { text: l.lines.join(' · '), tone: l.tone }
}

/** Keep the registry data and the review flag from one detection. */
function toLookup(det: { vehicle?: LookupVehicle | null; taxStatus?: TaxStatus | null; manualReview?: boolean }): LookupVehicle | null {
  if (det.vehicle) return { ...det.vehicle, taxStatus: det.taxStatus ?? det.vehicle.taxStatus, review: det.manualReview }
  return det.manualReview ? { review: true } : null
}

function toBlob(canvas: HTMLCanvasElement, quality: number) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not encode frame'))), 'image/jpeg', quality)
  })
}

function Stat({ label, value, unit, good }: { label: string; value: number | string; unit: string; good: boolean }) {
  return (
    <div className="min-w-[92px] rounded-xl border border-white/10 bg-black/70 px-3 py-2 backdrop-blur">
      <p className="text-[9px] font-semibold uppercase tracking-[0.2em] text-white/50">{label}</p>
      <p className={`font-mono text-[22px] font-bold leading-tight ${good ? 'text-emerald-300' : 'text-amber-300'}`}>
        {value}
        <span className="ml-1 text-[11px] font-medium text-white/50">{unit}</span>
      </p>
    </div>
  )
}

function drawTrack(ctx: CanvasRenderingContext2D, track: Track, rect: Box, now: number) {
  const tone = track.plate ? describe(track.vehicle).tone : TONES.unknown
  // Corners start wide and close onto the plate
  const lock = Math.min(1, (now - track.bornAt) / 220)
  const grow = (1 - lock) * 22 + 4
  const x = rect.x - grow
  const y = rect.y - grow
  const w = rect.w + grow * 2
  const h = rect.h + grow * 2
  const arm = Math.max(8, Math.min(w, h) * 0.34)

  ctx.globalAlpha = track.plate ? 1 : 0.55
  ctx.strokeStyle = tone
  ctx.lineWidth = track.locked ? 3 : 2
  ctx.beginPath()
  for (const [cx, cy, sx, sy] of [
    [x, y, 1, 1],
    [x + w, y, -1, 1],
    [x, y + h, 1, -1],
    [x + w, y + h, -1, -1],
  ]) {
    ctx.moveTo(cx + arm * sx, cy)
    ctx.lineTo(cx, cy)
    ctx.lineTo(cx, cy + arm * sy)
  }
  ctx.stroke()

  if (!track.locked) {
    // Scan line while the plate is still being read
    const t = (now % 700) / 700
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(x + 3, y + h * t)
    ctx.lineTo(x + w - 3, y + h * t)
    ctx.stroke()
  }
  ctx.globalAlpha = 1
  if (!track.plate) return

  const label = describeLines(track.vehicle)
  let lines = label.lines
  let labelTone = tone
  if (!track.locked) {
    // Not confirmed yet: say so briefly, then ask for review rather than showing 'Checking…' forever.
    lines = now - track.bornAt > CHECKING_GIVE_UP_MS ? ['NEEDS REVIEW · UNCONFIRMED READING'] : ['Checking…']
    labelTone = now - track.bornAt > CHECKING_GIVE_UP_MS ? AMBER : TONES.unknown
  }
  if (track.serviceFailures >= 2) {
    lines = ['SERVICE UNAVAILABLE · reading not refreshed']
    labelTone = AMBER
  }
  const rowH = 14
  const boxH = 28 + lines.length * rowH
  ctx.font = '700 18px ui-monospace, monospace'
  const plateWidth = ctx.measureText(track.plate).width
  ctx.font = '600 11px system-ui, sans-serif'
  const width = Math.min(ctx.canvas.clientWidth - 8, Math.max(plateWidth, ...lines.map((l) => ctx.measureText(l).width)) + 28)
  const left = Math.max(4, Math.min(ctx.canvas.clientWidth - width - 4, x + w / 2 - width / 2))
  const top = y - boxH - 8 > 4 ? y - boxH - 8 : y + h + 8
  ctx.fillStyle = 'rgba(2,6,23,0.86)'
  ctx.fillRect(left, top, width, boxH)
  ctx.fillStyle = labelTone
  ctx.fillRect(left, top, 3, boxH)
  ctx.fillStyle = '#fff'
  ctx.font = '700 18px ui-monospace, monospace'
  ctx.fillText(track.plate, left + 10, top + 20)
  ctx.font = '600 11px system-ui, sans-serif'
  lines.forEach((line, n) => {
    ctx.fillStyle = n === lines.length - 1 || lines.length === 1 ? labelTone : 'rgba(255,255,255,0.8)'
    ctx.fillText(line, left + 10, top + 20 + (n + 1) * rowH)
  })
}

export default function LiveCameraPage() {
  const { api } = useApi()
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const overlayRef = useRef<HTMLCanvasElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const startIdRef = useRef(0)
  const tracksRef = useRef<Track[]>([])
  const scanningRef = useRef(true)

  const [ready, setReady] = useState(false)
  const [cameraError, setCameraError] = useState<string | null>(null)
  const [scanning, setScanning] = useState(true)
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment')
  const [last, setLast] = useState<LastRead | null>(null)
  /** The text last shown for each plate, so a payment change refreshes the bottom bar too. */
  const lastTextRef = useRef(new Map<string, string>())
  const [stats, setStats] = useState({ cameraFps: 0, fps: 0, trackMs: 0, readMs: 0, size: '' })
  // A token refresh gives a new `api`; the camera loop must not restart because of it
  const apiRef = useRef(api)
  apiRef.current = api
  const [serviceError, setServiceError] = useState<string | null>(null)

  scanningRef.current = scanning

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
  }, [])

  const startCamera = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera API not available in this browser')
      return
    }
    const startId = ++startIdRef.current
    setCameraError(null)
    setReady(false)
    stopStream()
    tracksRef.current = []
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 },
        },
      })
      const video = videoRef.current
      if (startId !== startIdRef.current || !video) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }
      streamRef.current = stream
      video.srcObject = stream
      video.muted = true
      await video.play()
      if (startId === startIdRef.current) setReady(true)
    } catch (err) {
      if (startId !== startIdRef.current || (err as Error)?.name === 'AbortError') return
      stopStream()
      setCameraError(err instanceof Error ? err.message : 'Camera permission denied')
    }
  }, [facingMode, stopStream])

  useEffect(() => {
    void startCamera()
    return () => {
      startIdRef.current += 1
      stopStream()
    }
  }, [startCamera, stopStream])

  useEffect(() => {
    if (!ready) return
    const video = videoRef.current
    const overlay = overlayRef.current
    if (!video || !overlay) return

    const worker = new Worker(new URL('../../../lib/plate-worker.ts', import.meta.url))
    const crop = document.createElement('canvas')
    const full = document.createElement('canvas')
    const abort = new AbortController()
    let stopped = false
    let frame = 0
    let videoHandle = 0
    let drawHandle = 0
    let nextId = 1
    let inFlight = false // one plate request at a time, so reads never queue behind each other
    let processing = false // frames that arrive while the worker is busy are skipped, not queued
    let keepNext = false
    let rawFrames = typeof VideoFrame !== 'undefined'
    let wantFull = false
    let seeding: ((seeds: Extract<WorkerResponse, { type: 'seed' }>['seeds']) => void) | null = null
    let lastUsefulAt = performance.now()
    let lastFullAt = performance.now()
    let updatedAt = performance.now()
    let interval = 33
    let trackMs = 0
    let readMs = 0
    let cameraFrames = 0
    let trackedFrames = 0
    let statsAt = performance.now()

    const post = (message: WorkerRequest, transfer: Transferable[] = []) => worker.postMessage(message, transfer)

    const send = async (blob: Blob, mode: 'crop' | 'full') => {
      const form = new FormData()
      form.append('mode', mode)
      form.append('frame', blob, 'plate.jpg')
      const result = await apiRef.current<PlateResponse>('/live/plate-ocr', { method: 'POST', body: form, signal: abort.signal })
      setServiceError(null)
      return result
    }

    const fail = (err: unknown) => {
      if (!abort.signal.aborted) setServiceError(err instanceof Error ? err.message.slice(0, 120) : 'Plate reader unavailable')
    }

    const newTrack = (box: Box, template: Template, now: number): Track => ({
      id: nextId++,
      box,
      shown: box,
      vx: 0,
      vy: 0,
      template,
      age: 0,
      misses: 0,
      reads: new Map(),
      plate: null,
      locked: false,
      vehicle: null,
      failedReads: 0,
      nextReadAt: now,
      bornAt: now,
      serviceFailures: 0,
      okAt: now,
    })

    /** Two matching reads (or a registered plate read once with near certainty) lock a track. */
    const addRead = (track: Track, plate: string, conf: number, vehicle: LookupVehicle | null) => {
      const seen = track.reads.get(plate)
      const read = { count: (seen?.count ?? 0) + 1, conf: Math.max(seen?.conf ?? 0, conf), vehicle }
      track.reads.set(plate, read)
      const [best, info] = [...track.reads].sort((a, b) => b[1].count - a[1].count || b[1].conf - a[1].conf)[0]
      track.plate = best
      track.vehicle = info.vehicle
      track.failedReads = 0
      track.serviceFailures = 0
      track.okAt = performance.now()
      const wasLocked = track.locked
      // A reading that exactly matches a registry record is shown straight away as a preliminary candidate;
      // otherwise two identical reads or one very confident read are needed.
      track.locked = info.count >= 2 || Boolean(info.vehicle && (info.vehicle.category || info.vehicle.taxSummary)) || info.conf >= 0.97
      return track.locked && !wasLocked
    }

    const readTrack = async (track: Track) => {
      inFlight = true
      const started = performance.now()
      try {
        const scale = video.videoWidth / WORK_WIDTH
        const sx = Math.max(0, (track.box.x - track.box.w * 0.06) * scale)
        const sy = Math.max(0, (track.box.y - track.box.h * 0.06) * scale)
        const sw = Math.min(video.videoWidth - sx, track.box.w * 1.12 * scale)
        const sh = Math.min(video.videoHeight - sy, track.box.h * 1.12 * scale)
        if (sw < 40 || sh < 12) {
          track.nextReadAt = started + 500
          return
        }
        crop.width = Math.round(Math.min(480, Math.max(240, sw)))
        crop.height = Math.round((crop.width * sh) / sw)
        crop.getContext('2d')?.drawImage(video, sx, sy, sw, sh, 0, 0, crop.width, crop.height)
        const result = await send(await toBlob(crop, 0.85), 'crop')
        readMs = Math.round(performance.now() - started)
        // The track may have been dropped while this request was in flight; never apply an answer to a different plate.
        if (stopped || !tracksRef.current.includes(track)) return
        const det = result.detections?.[0]
        if (det?.plate) {
          lastUsefulAt = performance.now()
          const justLocked = addRead(track, det.plate, det.ocrConfidence ?? 0, toLookup(det))
          const { text, tone } = describe(track.vehicle)
          const changed = track.locked && lastTextRef.current.get(track.plate!) !== text
          if (track.locked) lastTextRef.current.set(track.plate!, text)
          if (justLocked || changed) {
            setLast({ plate: track.plate!, detail: text, tone, crop: crop.toDataURL('image/jpeg', 0.8), ms: Math.round(performance.now() - track.bornAt) })
          }
          track.nextReadAt = performance.now() + (track.locked ? REVERIFY_MS : 0)
        } else {
          track.failedReads += 1
          track.nextReadAt = performance.now() + 150 * 2 ** Math.min(5, track.failedReads)
        }
      } catch (err) {
        track.nextReadAt = performance.now() + 2000
        track.serviceFailures += 1
        fail(err)
      } finally {
        inFlight = false
      }
    }

    /** Fallback for plates the browser finder misses: the service searches the whole frame. */
    const fullScan = async () => {
      inFlight = true
      const started = performance.now()
      try {
        full.width = 640
        full.height = Math.round((640 * video.videoHeight) / video.videoWidth)
        full.getContext('2d')?.drawImage(video, 0, 0, full.width, full.height)
        keepNext = true // the worker remembers this moment; the car moves on before the answer
        const result = await send(await toBlob(full, 0.7), 'full')
        readMs = Math.round(performance.now() - started)
        const dets = (result.detections ?? []).filter((d) => d.plate && d.bbox)
        if (!dets.length || stopped) return
        const height = WORK_WIDTH * (video.videoHeight / video.videoWidth)
        const boxes = dets.map((d) => ({ x: d.bbox!.x * WORK_WIDTH, y: d.bbox!.y * height, w: d.bbox!.w * WORK_WIDTH, h: d.bbox!.h * height }))
        seeding = (seeds) => {
          seeds.forEach((seed, i) => {
            const det = dets[i]
            if (seed.texture < MIN_TEXTURE || seed.diff > MAX_DIFF) return
            const existing = tracksRef.current.find((t) => iou(t.box, seed.box) > 0.2)
            if (existing) {
              // Re-anchor a drifting box on the detector's position and refresh its registry data.
              existing.box = seed.box
              existing.shown = seed.box
              existing.template = seed.template
              existing.misses = 0
              if (det.plate) addRead(existing, det.plate, det.ocrConfidence ?? 0, toLookup(det))
              return
            }
            const track = newTrack(seed.box, seed.template, performance.now())
            addRead(track, det.plate!, det.ocrConfidence ?? 0, toLookup(det))
            tracksRef.current.push(track)
          })
        }
        post({ type: 'seed', boxes })
      } catch (err) {
        tracksRef.current.forEach((t) => { t.serviceFailures += 1 })
        fail(err)
      } finally {
        inFlight = false
      }
    }

    const apply = (message: Extract<WorkerResponse, { type: 'frame' }>) => {
      const now = performance.now()
      interval = interval * 0.8 + Math.min(200, now - updatedAt) * 0.2
      updatedAt = now
      trackedFrames += 1
      trackMs = trackMs ? trackMs * 0.9 + message.ms * 0.1 : message.ms
      if (!scanningRef.current) return

      for (const found of message.found) {
        const track = tracksRef.current.find((t) => t.id === found.id)
        if (!track) continue
        if (found.diff > MAX_DIFF || found.texture < MIN_TEXTURE) {
          track.misses += 1
          track.vx *= 0.5
          track.vy *= 0.5
          continue
        }
        track.vx = (found.box.x - track.box.x) * 0.6 + track.vx * 0.4
        track.vy = (found.box.y - track.box.y) * 0.6 + track.vy * 0.4
        track.box = found.box
        track.age += 1
        track.misses = 0
      }

      for (const { box, template } of message.candidates) {
        const track = tracksRef.current.find((t) => iou(t.box, box) > 0.3)
        if (!track) tracksRef.current.push(newTrack(box, template, now))
        else if (iou(track.box, box) > 0.45) {
          track.box = { x: (track.box.x + box.x) / 2, y: (track.box.y + box.y) / 2, w: (track.box.w + box.w) / 2, h: (track.box.h + box.h) / 2 }
          track.template = template
          track.misses = 0
        }
      }

      tracksRef.current = tracksRef.current
        .filter((t) => t.misses <= MAX_MISSES)
        // One box per place and per plate; the one seen in this frame for longest wins
        .sort((a, b) => a.misses - b.misses || Number(b.locked) - Number(a.locked) || b.age - a.age)
        .filter(
          (t, i, all) => !all.slice(0, i).some((other) => iou(other.box, t.box) > 0.3 || (t.plate && other.plate === t.plate)),
        )
        .slice(0, 4)

      if (inFlight) return
      if (tracksRef.current.some((t) => t.locked && t.misses === 0)) lastUsefulAt = now
      // Read one plate at a time, newest and largest first
      const next = tracksRef.current
        .filter((t) => t.misses === 0 && t.nextReadAt <= now && (t.age >= 2 || t.plate))
        .sort((a, b) => Number(a.locked) - Number(b.locked) || a.failedReads - b.failedReads || b.box.w - a.box.w)[0]
      wantFull = now - lastUsefulAt > FULL_SCAN_AFTER_MS || (tracksRef.current.length > 0 && now - lastFullAt > REANCHOR_MS)
      if (wantFull) {
        wantFull = false
        lastUsefulAt = now
        lastFullAt = now
        void fullScan()
      } else if (next) void readTrack(next)
    }

    worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
      if (stopped) return
      if (data.type === 'seed') {
        seeding?.(data.seeds)
        seeding = null
        return
      }
      processing = false
      if (data.type === 'unsupported') rawFrames = false
      else apply(data)
    }
    worker.onerror = () => setServiceError('Plate tracker failed to start')

    const grab = async () => {
      if (processing || !video.videoWidth) return
      processing = true
      try {
        const height = Math.round((WORK_WIDTH * video.videoHeight) / video.videoWidth)
        const source = rawFrames
          ? new VideoFrame(video)
          : await createImageBitmap(video, { resizeWidth: WORK_WIDTH, resizeHeight: height })
        if (stopped) return source.close()
        const tracks = tracksRef.current.map((t) => ({
          id: t.id,
          box: { ...t.box, x: t.box.x + t.vx, y: t.box.y + t.vy },
          template: t.template,
        }))
        post({ type: 'frame', source, width: WORK_WIDTH, height, tracks, locate: frame++ % LOCATE_EVERY === 0, keep: keepNext }, [source])
        keepNext = false
      } catch {
        processing = false
      }
    }

    const draw = () => {
      if (stopped) return
      drawHandle = requestAnimationFrame(draw)
      const now = performance.now()
      if (now - statsAt >= 500) {
        const seconds = (now - statsAt) / 1000
        setStats({
          cameraFps: Math.round(cameraFrames / seconds),
          fps: Math.round(trackedFrames / seconds),
          trackMs: Math.round(trackMs),
          readMs,
          size: `${video.videoWidth}×${video.videoHeight}`,
        })
        cameraFrames = 0
        trackedFrames = 0
        statsAt = now
      }
      const ctx = overlay.getContext('2d')
      if (!ctx || !video.videoWidth) return
      const dpr = Math.min(1.5, window.devicePixelRatio || 1)
      const cw = overlay.clientWidth
      const ch = overlay.clientHeight
      if (overlay.width !== Math.round(cw * dpr) || overlay.height !== Math.round(ch * dpr)) {
        overlay.width = Math.round(cw * dpr)
        overlay.height = Math.round(ch * dpr)
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, cw, ch)
      if (!scanningRef.current) {
        tracksRef.current = []
        return
      }
      // The video uses object-cover, so map analysis pixels the same way
      const cover = Math.max(cw / video.videoWidth, ch / video.videoHeight)
      const offsetX = (cw - video.videoWidth * cover) / 2
      const offsetY = (ch - video.videoHeight * cover) / 2
      const zoom = (video.videoWidth / WORK_WIDTH) * cover
      // Lead the box by its own motion to make up for the time the pixels took to process
      const lead = Math.min(1.5, (now - updatedAt) / Math.max(16, interval))
      for (const t of tracksRef.current) {
        const moving = t.misses === 0 ? lead : 0
        t.shown = {
          x: t.shown.x + (t.box.x + t.vx * moving - t.shown.x) * 0.75,
          y: t.shown.y + (t.box.y + t.vy * moving - t.shown.y) * 0.75,
          w: t.shown.w + (t.box.w - t.shown.w) * 0.35,
          h: t.shown.h + (t.box.h - t.shown.h) * 0.35,
        }
        // Unread candidates only appear once they have held still for a few frames
        if (!t.plate && (t.age < 4 || t.failedReads > 2 || t.misses > 1)) continue
        if (t.misses > 3) continue
        drawTrack(ctx, t, { x: offsetX + t.shown.x * zoom, y: offsetY + t.shown.y * zoom, w: t.shown.w * zoom, h: t.shown.h * zoom }, now)
      }
    }

    // Camera frames drive the tracking; the screen refresh drives the drawing
    const usesVideoFrames = 'requestVideoFrameCallback' in video
    const onFrame = () => {
      if (stopped) return
      cameraFrames += 1
      if (scanningRef.current) void grab()
      videoHandle = usesVideoFrames ? video.requestVideoFrameCallback(onFrame) : requestAnimationFrame(onFrame)
    }
    onFrame()
    drawHandle = requestAnimationFrame(draw)

    return () => {
      stopped = true
      abort.abort()
      worker.terminate()
      cancelAnimationFrame(drawHandle)
      if (usesVideoFrames) video.cancelVideoFrameCallback(videoHandle)
      else cancelAnimationFrame(videoHandle)
      tracksRef.current = []
    }
  }, [ready])

  return (
    <div className="relative h-[100dvh] w-full overflow-hidden bg-black">
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        className={`absolute inset-0 h-full w-full object-cover ${cameraError ? 'opacity-0' : 'opacity-100'}`}
      />
      <canvas ref={overlayRef} className="pointer-events-none absolute inset-0 z-10 h-full w-full" />

      {cameraError ? (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 px-6 text-center text-white/80">
          <VideoOff className="h-10 w-10 text-white/50" />
          <p className="text-[15px] font-medium">Camera unavailable</p>
          <p className="max-w-sm text-[13px] text-white/50">Allow camera access, then reconnect.</p>
          <button type="button" onClick={() => void startCamera()} className="mt-2 rounded-full bg-white px-4 py-2 text-[13px] font-semibold text-[#0f172a]">
            Try again
          </button>
        </div>
      ) : null}

      <div className="absolute left-3 right-3 top-3 z-30 flex items-start justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="rounded-full bg-black/55 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-white backdrop-blur">
            <span className="mr-2 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-[#ef4444]" />
            Live
          </div>
          {serviceError ? (
            <div className="max-w-[320px] truncate rounded-full bg-rose-950/80 px-3 py-1.5 text-[11px] text-rose-200">{serviceError}</div>
          ) : null}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={() => setScanning((v) => !v)}
            className={`inline-flex h-9 items-center gap-1.5 rounded-full border border-white/20 px-3 text-[12px] font-semibold backdrop-blur ${scanning ? 'bg-white text-[#0f172a]' : 'bg-black/55 text-white'}`}
          >
            <ScanLine className="h-3.5 w-3.5" strokeWidth={1.85} />
            {scanning ? 'Auto on' : 'Auto off'}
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

      {ready ? (
        <div className="absolute left-3 top-14 z-30 flex gap-2" title="Track: time to follow plates in one camera frame. Read: time for the last plate read.">
          <Stat label="FPS" value={stats.fps} unit={`/ ${stats.cameraFps} cam`} good={stats.fps >= 24} />
          <Stat label="Track" value={stats.trackMs} unit="ms" good={stats.trackMs <= 20} />
          <Stat label="Read" value={stats.readMs || '—'} unit={stats.readMs ? 'ms' : ''} good={stats.readMs <= 300} />
        </div>
      ) : null}

      <div className="absolute bottom-4 left-3 right-3 z-30 flex flex-col items-start gap-2">
        {last && !serviceError ? (
          <div className="flex items-center gap-3 overflow-hidden rounded-xl bg-black/70 p-2 pr-4 backdrop-blur" style={{ boxShadow: `inset 3px 0 0 ${last.tone}` }}>
            {last.crop ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={last.crop} alt="" className="ml-1 h-11 w-28 rounded-md object-contain" />
            ) : null}
            <div>
              <p className="font-mono text-[17px] font-bold tracking-[0.1em] text-white">{last.plate}</p>
              <p className="text-[11px] font-semibold" style={{ color: last.tone }}>
                {last.detail} <span className="font-normal text-white/50">· locked in {last.ms} ms</span>
              </p>
            </div>
          </div>
        ) : null}
        <p className="px-1 text-[10px] text-white/50">
          Preliminary AI reading, fictional demo registry · Green = paid · Red = unpaid or part-paid · Detections do not establish a violation{stats.size ? ` · camera ${stats.size}` : ''}
        </p>
      </div>
    </div>
  )
}
