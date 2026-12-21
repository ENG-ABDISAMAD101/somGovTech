'use client'

import { useEffect, useRef, useState } from 'react'

type Det = {
  track_id: number
  x: number
  y: number
  w: number
  h: number
  plate?: string | null
  tax_status?: string
  confidence?: number
}

type FramePayload = { frame: number; time_s: number; detections: Det[] }

type DetectionFile = {
  camera_id: string
  fps: number
  frames: FramePayload[]
  tax_status_note?: string
}

type Props = {
  cameraName: string
  cameraId: string
  videoUrl: string | null
  detectionsUrl: string | null
  monitoring: boolean
}

function taxColor(status: string | undefined | null) {
  if (status === 'GREEN') return '#22c55e'
  if (status === 'RED') return '#ef4444'
  return '#38bdf8' // BLUE unknown / unread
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

function detsAtTime(file: DetectionFile | null, t: number): Det[] {
  if (!file?.frames?.length) return []
  // Binary-ish scan: frames are ordered by time_s
  let lo = 0
  let hi = file.frames.length - 1
  let chosen = file.frames[0]
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const fr = file.frames[mid]
    if (fr.time_s <= t) {
      chosen = fr
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return chosen.detections || []
}

export default function CctvFeed({
  cameraName,
  cameraId,
  videoUrl,
  detectionsUrl,
  monitoring,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const detFileRef = useRef<DetectionFile | null>(null)
  const [hasVideo, setHasVideo] = useState(Boolean(videoUrl))
  const [clock, setClock] = useState(() => new Date())
  const rvfcHandle = useRef<number | null>(null)
  const rafHandle = useRef<number | null>(null)

  useEffect(() => {
    const t = setInterval(() => setClock(new Date()), 1000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    setHasVideo(Boolean(videoUrl))
    detFileRef.current = null
    if (!detectionsUrl) return
    let dead = false
    fetch(detectionsUrl, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (!dead && body?.frames) detFileRef.current = body as DetectionFile
      })
      .catch(() => {
        if (!dead) detFileRef.current = null
      })
    return () => {
      dead = true
    }
  }, [detectionsUrl, videoUrl])

  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    if (monitoring) v.play().catch(() => undefined)
    else v.pause()
  }, [monitoring, videoUrl])

  useEffect(() => {
    const video = videoRef.current
    const canvas = canvasRef.current
    if (!video || !canvas) return

    const draw = (mediaTime: number) => {
      const wrap = wrapRef.current
      const boxW = wrap?.clientWidth || video.clientWidth || 1280
      const boxH = wrap?.clientHeight || video.clientHeight || 720
      if (canvas.width !== boxW || canvas.height !== boxH) {
        canvas.width = boxW
        canvas.height = boxH
      }
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.clearRect(0, 0, boxW, boxH)
      if (!hasVideo || !monitoring) return

      const rect = contentRect(video)
      const dets = detsAtTime(detFileRef.current, mediaTime)
      for (const d of dets) {
        const color = taxColor(d.tax_status)
        const x = rect.x + d.x * rect.w
        const y = rect.y + d.y * rect.h
        const bw = Math.max(2, d.w * rect.w)
        const bh = Math.max(2, d.h * rect.h)
        ctx.strokeStyle = color
        ctx.lineWidth = 1.5
        ctx.strokeRect(x, y, bw, bh)

        // Plate text ONLY — never show class / track / UNREADABLE
        if (d.plate) {
          const label = d.plate
          ctx.font = '600 11px ui-monospace, Menlo, monospace'
          const tw = ctx.measureText(label).width + 8
          const ly = Math.max(12, y - 3)
          ctx.fillStyle = 'rgba(0,0,0,0.72)'
          ctx.fillRect(x, ly - 12, tw, 14)
          ctx.fillStyle = '#fff'
          ctx.fillText(label, x + 4, ly - 1)
        }
      }
    }

    const videoEl = video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number
      cancelVideoFrameCallback?: (h: number) => void
    }

    if (typeof videoEl.requestVideoFrameCallback === 'function') {
      const onFrame = (_now: number, meta: { mediaTime: number }) => {
        draw(meta.mediaTime)
        rvfcHandle.current = videoEl.requestVideoFrameCallback!(onFrame)
      }
      rvfcHandle.current = videoEl.requestVideoFrameCallback(onFrame)
      return () => {
        if (rvfcHandle.current != null && videoEl.cancelVideoFrameCallback) {
          videoEl.cancelVideoFrameCallback(rvfcHandle.current)
        }
      }
    }

    // Fallback: rAF + currentTime
    const loop = () => {
      draw(video.currentTime || 0)
      rafHandle.current = requestAnimationFrame(loop)
    }
    rafHandle.current = requestAnimationFrame(loop)
    return () => {
      if (rafHandle.current != null) cancelAnimationFrame(rafHandle.current)
    }
  }, [hasVideo, monitoring, videoUrl])

  const ts = clock.toISOString().replace('T', ' ').slice(0, 19)

  if (!videoUrl || !hasVideo) {
    return (
      <div className="relative flex h-full w-full items-center justify-center overflow-hidden bg-black">
        <p className="text-sm font-medium tracking-wide text-white/80">No recording for this camera</p>
        <div className="pointer-events-none absolute left-3 top-3 rounded bg-black/60 px-2 py-1 text-[11px] font-semibold text-white">
          {cameraId.toUpperCase()} · {cameraName}
        </div>
      </div>
    )
  }

  return (
    <div ref={wrapRef} className="relative h-full w-full overflow-hidden bg-black">
      <video
        ref={videoRef}
        src={videoUrl}
        className="h-full w-full object-contain"
        loop
        muted
        playsInline
        // Keep playbackRate 1.0 — slowing is baked into the file
        onError={() => setHasVideo(false)}
        onLoadedMetadata={() => setHasVideo(true)}
      />
      <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />

      <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-2 rounded bg-black/60 px-2 py-1 text-[11px] font-semibold tracking-wide text-white">
        <span className={`h-2 w-2 rounded-full ${monitoring ? 'animate-pulse bg-red-500' : 'bg-zinc-500'}`} />
        {monitoring ? 'REC' : 'PAUSE'}
        <span className="text-white/40">|</span>
        RECORDED
        <span className="text-white/40">|</span>
        {cameraId.toUpperCase()}
        <span className="text-white/40">|</span>
        {cameraName}
      </div>
      <div className="pointer-events-none absolute right-3 top-3 rounded bg-black/60 px-2 py-1 font-mono text-[11px] text-white/90">
        {ts} UTC
      </div>
      <div className="pointer-events-none absolute bottom-3 left-3 rounded bg-black/60 px-2 py-1 text-[10px] uppercase tracking-[0.12em] text-amber-200/90">
        Tax colors simulated · green paid · red due · blue unknown
      </div>
    </div>
  )
}
