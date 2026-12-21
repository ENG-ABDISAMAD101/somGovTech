'use client'

import { useEffect, useRef, useState } from 'react'
import { taxStatusToOverlayColor, type VisionTaxColor } from '@somgov/shared'
import { visibleTracksAtTime } from '@/lib/vision-timeline'

export type VisionFrameDet = {
  track_id: number
  x: number
  y: number
  w: number
  h: number
  plate?: string | null
  tax_status?: string | null
  overlay_color?: VisionTaxColor
  class?: string
  confidence?: number
  /** Physical plate ROI (normalized) when OCR evidence includes it. */
  plate_bbox?: { x: number; y: number; w: number; h: number }
}

type TrackFrame = {
  frame: number
  time_s: number
  bbox: { x: number; y: number; w: number; h: number }
  bbox_raw?: { x: number; y: number; w: number; h: number }
  confidence?: number
}

export type PlateEvidence = {
  time_s: number
  frame?: number
  /** Vehicle bbox at OCR moment (normalized). */
  bbox?: { x: number; y: number; w: number; h: number }
  /** Physical plate ROI when detected (normalized). */
  plate_bbox?: { x: number; y: number; w: number; h: number }
}

export type VisionTrack = {
  track_id: number
  class?: string
  plate?: string | null
  plate_confidence?: number | null
  /** OCR proof — plate text near this moment; tax follows track after. */
  plate_evidence?: PlateEvidence | null
  tax_status?: string | null
  /** Streaming lifecycle: ACTIVE | OCCLUDED | LOST | EXPIRED */
  state?: string | null
  frames: TrackFrame[]
}

export type VisionTracksFile = {
  fps: number
  duration_s?: number
  width?: number
  height?: number
  source?: string
  tracks: VisionTrack[]
}

function colorFor(status: string | null | undefined, overlay?: VisionTaxColor) {
  const c = overlay || taxStatusToOverlayColor(status)
  if (c === 'GREEN') return '#22c55e'
  if (c === 'RED') return '#ef4444'
  return '#38bdf8'
}

function contentRect(el: HTMLVideoElement) {
  const cw = el.clientWidth
  const ch = el.clientHeight
  const vw = el.videoWidth || 1280
  const vh = el.videoHeight || 720
  if (!cw || !ch || !vw || !vh) return { x: 0, y: 0, w: cw || 1, h: ch || 1 }
  const scale = Math.min(cw / vw, ch / vh)
  const w = vw * scale
  const h = vh * scale
  return { x: (cw - w) / 2, y: (ch - h) / 2, w, h }
}

function detsAtTime(file: VisionTracksFile | null, t: number): VisionFrameDet[] {
  // Timestamp-indexed only — never "last plate" global state
  const rows = visibleTracksAtTime(file, t)
  return rows.map(({ track, bbox, confidence, showPlate, showTax, plateBbox }) => ({
    track_id: track.track_id,
    x: bbox.x,
    y: bbox.y,
    w: bbox.w,
    h: bbox.h,
    // Plate text bound to this trackId at this timestamp only
    plate: showPlate ? track.plate ?? null : null,
    // Tax bound to same trackId — expires when showTax is false / track gone
    tax_status: showTax ? track.tax_status ?? null : null,
    class: track.class,
    confidence,
    // Relative plate ROI (moves with vehicle) — never absolute evidence coords
    ...(showPlate && plateBbox ? { plate_bbox: plateBbox } : {}),
  }))
}

type PlaybackMetrics = {
  firstFrameMs: number | null
  canPlayMs: number | null
  seekMs: number | null
}

type Props = {
  videoUrl: string | null
  tracks: VisionTracksFile | null
  playing: boolean
  cameraLabel?: string
  selectedTrackId?: number | null
  onSelectTrack?: (id: number | null) => void
  playbackRate?: number
  /** Bounded playback delay (seconds) so inference can stay ahead — shown in HUD. */
  streamDelaySec?: number | null
  feedMode?: 'recorded' | 'live' | 'simulated'
  className?: string
  onTime?: (t: number) => void
  onReady?: () => void
  onError?: (message: string) => void
  onMetrics?: (m: PlaybackMetrics) => void
}

export default function VisionOverlay({
  videoUrl,
  tracks,
  playing,
  cameraLabel,
  selectedTrackId,
  onSelectTrack,
  playbackRate = 1,
  streamDelaySec = null,
  feedMode = 'recorded',
  className,
  onTime,
  onReady,
  onError,
  onMetrics,
}: Props) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const tracksRef = useRef(tracks)
  const onTimeRef = useRef(onTime)
  const lastUiTimeRef = useRef(0)
  const loadStartedRef = useRef(performance.now())
  const metricsRef = useRef<PlaybackMetrics>({ firstFrameMs: null, canPlayMs: null, seekMs: null })
  const seekStartedRef = useRef<number | null>(null)
  const [clock, setClock] = useState(() => new Date())
  const rvfc = useRef<number | null>(null)
  const raf = useRef<number | null>(null)

  useEffect(() => {
    tracksRef.current = tracks
  }, [tracks])

  useEffect(() => {
    onTimeRef.current = onTime
  }, [onTime])

  useEffect(() => {
    const id = setInterval(() => setClock(new Date()), 1000)
    return () => clearInterval(id)
  }, [])

  useEffect(() => {
    loadStartedRef.current = performance.now()
    metricsRef.current = { firstFrameMs: null, canPlayMs: null, seekMs: null }
  }, [videoUrl])

  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    v.playbackRate = playbackRate
    if (playing) v.play().catch(() => undefined)
    else v.pause()
  }, [playing, videoUrl, playbackRate])

  useEffect(() => {
    const video = videoRef.current
    if (!video || !videoUrl) return

    let readySent = false
    const emit = () => onMetrics?.(metricsRef.current)
    const markReady = () => {
      if (readySent) return
      readySent = true
      onReady?.()
    }

    const onLoadedData = () => {
      if (metricsRef.current.firstFrameMs == null) {
        metricsRef.current.firstFrameMs = Math.round(performance.now() - loadStartedRef.current)
        emit()
      }
      markReady()
    }
    const onCanPlay = () => {
      if (metricsRef.current.canPlayMs == null) {
        metricsRef.current.canPlayMs = Math.round(performance.now() - loadStartedRef.current)
        emit()
      }
      markReady()
    }
    const onLoadedMeta = () => {
      // Metadata alone is enough to dismiss the buffer stage if decode is slow
      if (video.readyState >= 1) markReady()
    }
    const onVidError = () => {
      const code = video.error?.code
      const detail =
        code === 2
          ? 'Network error loading recording'
          : code === 4
            ? 'Recording format not supported or media URL rejected'
            : 'Failed to load recording'
      onError?.(detail)
    }
    const onSeeking = () => {
      seekStartedRef.current = performance.now()
    }
    const onSeeked = () => {
      if (seekStartedRef.current != null) {
        metricsRef.current.seekMs = Math.round(performance.now() - seekStartedRef.current)
        seekStartedRef.current = null
        emit()
      }
    }

    video.addEventListener('loadedmetadata', onLoadedMeta)
    video.addEventListener('loadeddata', onLoadedData)
    video.addEventListener('canplay', onCanPlay)
    video.addEventListener('error', onVidError)
    video.addEventListener('seeking', onSeeking)
    video.addEventListener('seeked', onSeeked)
    // If the element already has data (cached), clear the loader immediately
    if (video.readyState >= 2) markReady()

    return () => {
      video.removeEventListener('loadedmetadata', onLoadedMeta)
      video.removeEventListener('loadeddata', onLoadedData)
      video.removeEventListener('canplay', onCanPlay)
      video.removeEventListener('error', onVidError)
      video.removeEventListener('seeking', onSeeking)
      video.removeEventListener('seeked', onSeeked)
    }
  }, [videoUrl, onReady, onError, onMetrics])

  useEffect(() => {
    const video = videoRef.current
    const canvas = canvasRef.current
    if (!video || !canvas) return

    const draw = (mediaTime: number) => {
      // Prefer the element clock — stays locked to the visible video frame (CCTV sync)
      const t = Number.isFinite(video.currentTime) ? video.currentTime : mediaTime
      // Canvas every frame; React parent at ~8 Hz to avoid re-render storms
      const now = performance.now()
      if (now - lastUiTimeRef.current > 125) {
        lastUiTimeRef.current = now
        onTimeRef.current?.(t)
      }
      const wrap = wrapRef.current
      const dpr = window.devicePixelRatio || 1
      const boxW = wrap?.clientWidth || video.clientWidth || 1280
      const boxH = wrap?.clientHeight || video.clientHeight || 720
      if (canvas.width !== Math.floor(boxW * dpr) || canvas.height !== Math.floor(boxH * dpr)) {
        canvas.width = Math.floor(boxW * dpr)
        canvas.height = Math.floor(boxH * dpr)
        canvas.style.width = `${boxW}px`
        canvas.style.height = `${boxH}px`
      }
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, boxW, boxH)
      if (!videoUrl) return

      const rect = contentRect(video)
      const dets = detsAtTime(tracksRef.current, t)
      for (const d of dets) {
        const selected = selectedTrackId != null && d.track_id === selectedTrackId
        const color = colorFor(d.tax_status)
        const x = rect.x + d.x * rect.w
        const y = rect.y + d.y * rect.h
        const bw = Math.max(2, d.w * rect.w)
        const bh = Math.max(2, d.h * rect.h)
        ctx.strokeStyle = color
        ctx.lineWidth = selected ? 2.5 : 1.5
        ctx.strokeRect(x, y, bw, bh)
        // Tight physical plate box when OCR evidence includes a plate ROI
        if (d.plate_bbox && d.plate_bbox.w > 0 && d.plate_bbox.h > 0) {
          const px = rect.x + d.plate_bbox.x * rect.w
          const py = rect.y + d.plate_bbox.y * rect.h
          const pw = Math.max(2, d.plate_bbox.w * rect.w)
          const ph = Math.max(2, d.plate_bbox.h * rect.h)
          ctx.strokeStyle = color
          ctx.lineWidth = 1.25
          ctx.setLineDash([4, 3])
          ctx.strokeRect(px, py, pw, ph)
          ctx.setLineDash([])
        }
        if (d.plate) {
          const label = String(d.plate)
          ctx.font = '600 12px ui-monospace, Menlo, monospace'
          const tw = ctx.measureText(label).width + 10
          // Anchor label to the fitted box top — not a drifted wide YOLO rectangle
          const labelH = 15
          const ly = y < labelH + 2 ? y + labelH + 2 : y - 3
          const lx = Math.min(Math.max(0, x + Math.max(0, (bw - tw) / 2)), Math.max(0, boxW - tw))
          ctx.fillStyle = 'rgba(0,0,0,0.78)'
          ctx.fillRect(lx, ly - labelH, tw, labelH)
          ctx.fillStyle = '#fff'
          ctx.fillText(label, lx + 5, ly - 3)
        }
      }
    }

    const videoEl = video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number
      cancelVideoFrameCallback?: (h: number) => void
    }

    const paint = () => draw(video.currentTime || 0)
    // Keep overlays locked while paused / after scrub (RVFC only fires on new frames)
    video.addEventListener('seeked', paint)
    video.addEventListener('timeupdate', paint)
    video.addEventListener('pause', paint)
    video.addEventListener('play', paint)
    paint()

    if (typeof videoEl.requestVideoFrameCallback === 'function') {
      const onFrame = (_now: number, meta: { mediaTime: number }) => {
        draw(meta.mediaTime)
        rvfc.current = videoEl.requestVideoFrameCallback!(onFrame)
      }
      rvfc.current = videoEl.requestVideoFrameCallback(onFrame)
      return () => {
        video.removeEventListener('seeked', paint)
        video.removeEventListener('timeupdate', paint)
        video.removeEventListener('pause', paint)
        video.removeEventListener('play', paint)
        if (rvfc.current != null && videoEl.cancelVideoFrameCallback) {
          videoEl.cancelVideoFrameCallback(rvfc.current)
        }
      }
    }

    const loop = () => {
      paint()
      raf.current = requestAnimationFrame(loop)
    }
    raf.current = requestAnimationFrame(loop)
    return () => {
      video.removeEventListener('seeked', paint)
      video.removeEventListener('timeupdate', paint)
      video.removeEventListener('pause', paint)
      video.removeEventListener('play', paint)
      if (raf.current != null) cancelAnimationFrame(raf.current)
    }
  }, [videoUrl, selectedTrackId])

  const ts = clock.toISOString().replace('T', ' ').slice(0, 19)

  if (!videoUrl) {
    return (
      <div className={`flex h-full items-center justify-center bg-black text-sm text-white/70 ${className || ''}`}>
        No recording
      </div>
    )
  }

  return (
    <div ref={wrapRef} className={`relative h-full w-full overflow-hidden bg-black ${className || ''}`}>
      <video
        ref={videoRef}
        src={videoUrl || undefined}
        className="h-full w-full object-contain"
        loop
        muted
        playsInline
        preload="auto"
        crossOrigin="anonymous"
        controls={false}
        onClick={(e) => {
          e.preventDefault()
        }}
      />
      <canvas
        ref={canvasRef}
        className="pointer-events-none absolute inset-0 h-full w-full"
        onClick={() => onSelectTrack?.(null)}
      />
      <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-2 rounded bg-black/60 px-2 py-1 text-[11px] font-semibold tracking-wide text-white">
        <span className={`h-2 w-2 rounded-full ${playing ? 'animate-pulse bg-red-500' : 'bg-zinc-500'}`} />
        {playing ? 'LIVE' : 'PAUSE'}
        <span className="text-white/40">|</span>
        {(feedMode || 'recorded').toUpperCase()}
        {streamDelaySec != null && streamDelaySec > 0 ? (
          <>
            <span className="text-white/40">|</span>
            <span className="font-mono text-amber-200">DELAY {streamDelaySec.toFixed(1)}s</span>
          </>
        ) : null}
        {cameraLabel ? (
          <>
            <span className="text-white/40">|</span>
            {cameraLabel}
          </>
        ) : null}
      </div>
      <div className="pointer-events-none absolute right-3 top-3 rounded bg-black/60 px-2 py-1 font-mono text-[11px] text-white/90">
        {ts} UTC
      </div>
      <div className="pointer-events-none absolute bottom-3 left-3 rounded bg-black/60 px-2 py-1 text-[10px] uppercase tracking-[0.12em] text-sky-200/90">
        Tax colors: green paid · red due · blue unknown (DB gray)
      </div>
    </div>
  )
}
