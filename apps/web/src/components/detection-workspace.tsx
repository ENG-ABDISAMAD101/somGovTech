'use client'

/**
 * Playback of stored detection results: video, synced box overlay and statistics.
 * Read-only. No model runs here; everything drawn comes from the saved tracks file.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Pause, Play } from 'lucide-react'
import { SourceBadge } from '@somgov/ui'
import type { VisionTrack } from '@/components/vision-overlay'
import { useApi, useAuth } from '@/lib/auth'
import { downloadToCache, readCached, writeCached, type MediaKey } from '@/lib/media-cache'
import { visionPlaybackUrl } from '@/lib/vision-media'
import { sampleTrackAtTime } from '@/lib/vision-timeline'

export type DetectionScene = {
  id: string
  name: string
  cameraId: string
  cameraName?: string
  location?: string | null
  duration?: number | null
  fps?: number | null
  width?: number | null
  height?: number | null
  processingDevice?: string | null
  completedAt?: string | null
}

type DetectedTrack = VisionTrack & {
  label: string
  status: 'NORMAL' | 'INSPECT'
  color: 'GREEN' | 'RED'
  reason: string | null
  mapped: boolean
  /** Set when a vehicle-type model has named this track; its label can then be shown as is. */
  vehicle_type?: string | null
  first_s: number
  last_s: number
}

type DetectionFile = {
  class_map: Record<string, string>
  inspection: { median_confidence_below?: number }
  models: { vehicle: string; tracker: string; device: string; imgsz: number }
  stats: {
    tracks_total: number
    tracks_inspect: number
    by_class: Record<string, number>
    sample_fps: number
    processing_seconds: number
    ai_frames_per_second: number | null
  }
  tracks: DetectedTrack[]
}

const GREEN = '#22c55e'
const RED = '#ef4444'
const RATES = [0.5, 1, 2]
/** A box is carried across a detector miss this short, between two real sightings of one vehicle. */
const HOLD_GAP_SEC = 1
/** Misses this short are always bridged. */
const SHORT_GAP_SEC = 0.4

function clock(seconds: number) {
  const s = Math.max(0, Math.floor(seconds || 0))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/**
 * Detector boxes wobble a few pixels between samples. Average each one with its neighbours on
 * both sides (equally many of each, so a moving vehicle's box does not trail behind it).
 */
function steady(track: DetectedTrack): DetectedTrack {
  const frames = track.frames.map((frame, i) => {
    let k = Math.min(2, i, track.frames.length - 1 - i)
    while (k > 0 && track.frames[i + k].time_s - track.frames[i - k].time_s > SHORT_GAP_SEC * 1.5) k -= 1
    if (!k) return frame
    const near = track.frames.slice(i - k, i + k + 1)
    const mean = (key: 'x' | 'y' | 'w' | 'h') => near.reduce((sum, f) => sum + f.bbox[key], 0) / near.length
    return { ...frame, bbox: { x: mean('x'), y: mean('y'), w: mean('w'), h: mean('h') } }
  })
  return { ...track, frames }
}

type Box = { x: number; y: number; w: number; h: number }

/** Share of `a` that lies inside `b`. */
function coverage(a: Box, b: Box) {
  const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
  const h = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
  return (w * h) / (a.w * a.h || 1)
}

/**
 * Over a longer miss the box is only carried if the vehicle barely moved between the two
 * sightings; the camera is often moving, and a box carried across a big move floats loose.
 */
function carried(track: DetectedTrack, t: number) {
  const next = track.frames.findIndex((f) => f.time_s > t)
  if (next <= 0) return true
  const a = track.frames[next - 1]
  const b = track.frames[next]
  return b.time_s - a.time_s <= SHORT_GAP_SEC || (coverage(a.bbox, b.bbox) > 0.6 && coverage(b.bbox, a.bbox) > 0.6)
}

/**
 * A small box inside a much bigger vehicle, ending well above its wheels, is a door or
 * window of that vehicle. One standing in front of it reaches about as low, and stays.
 */
function isPartOf(part: Box, whole: Box) {
  return (
    whole.w * whole.h > part.w * part.h * 1.8 &&
    coverage(part, whole) >= 0.75 &&
    whole.y + whole.h - (part.y + part.h) > whole.h * 0.08
  )
}

function visibleAt(tracks: DetectedTrack[], t: number) {
  const out: { track: DetectedTrack; bbox: Box; confidence: number }[] = []
  for (const track of tracks) {
    if (t < track.first_s - 0.05 || t > track.last_s + 0.1) continue
    const sample = sampleTrackAtTime(track, t, HOLD_GAP_SEC)
    if (sample && carried(track, t)) out.push({ track, bbox: sample.bbox, confidence: sample.confidence ?? 0 })
  }
  return out.filter((v) => !out.some((other) => other !== v && isPartOf(v.bbox, other.bbox)))
}

/** Seconds the frame takes to close in on a vehicle when it first appears. */
const LOCK_ON_S = 0.45
const TRAIL_S = 1.2

/**
 * One vehicle frame. All motion is a function of the video clock, so pausing,
 * seeking and replaying always draw the same picture.
 */
function drawEngineFrame(
  ctx: CanvasRenderingContext2D,
  box: { x: number; y: number; w: number; h: number },
  red: boolean,
  age: number,
  t: number,
  fade: number,
) {
  const color = red ? RED : GREEN
  const lock = Math.min(1, Math.max(0, age / LOCK_ON_S))
  const ease = 1 - (1 - lock) ** 3
  const grow = (1 - ease) * Math.min(box.w, box.h) * 0.3
  const x = box.x - grow
  const y = box.y - grow
  const w = box.w + grow * 2
  const h = box.h + grow * 2
  const arm = Math.max(5, Math.min(22, Math.min(w, h) * 0.24))
  const thick = Math.max(1.6, Math.min(3, Math.min(w, h) * 0.035))

  ctx.save()
  ctx.globalAlpha = (0.35 + 0.65 * ease) * fade
  ctx.fillStyle = red ? 'rgba(239,68,68,0.07)' : 'rgba(34,197,94,0.05)'
  ctx.fillRect(x, y, w, h)
  ctx.strokeStyle = red ? 'rgba(239,68,68,0.45)' : 'rgba(34,197,94,0.4)'
  ctx.lineWidth = 1
  ctx.strokeRect(x, y, w, h)

  // Corner brackets; uncertain vehicles pulse. No canvas shadows: they make playback stutter.
  ctx.strokeStyle = color
  ctx.lineWidth = red ? thick + Math.abs(Math.sin(t * 4)) : thick
  ctx.lineCap = 'round'
  ctx.beginPath()
  for (const [cx, cy, dx, dy] of [
    [x, y, 1, 1],
    [x + w, y, -1, 1],
    [x, y + h, 1, -1],
    [x + w, y + h, -1, -1],
  ]) {
    ctx.moveTo(cx + dx * arm, cy)
    ctx.lineTo(cx, cy)
    ctx.lineTo(cx, cy + dy * arm)
  }
  ctx.stroke()

  // Scan line while locking on.
  if (lock < 1) {
    const sy = y + h * lock
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(x, sy)
    ctx.lineTo(x + w, sy)
    ctx.stroke()
  }
  ctx.restore()
}

/** Where this vehicle has just been: its own recorded positions, fading with age. */
function drawTrail(
  ctx: CanvasRenderingContext2D,
  track: DetectedTrack,
  t: number,
  view: { ox: number; oy: number; vw: number; vh: number },
) {
  const points = track.frames.filter((f) => f.time_s <= t && f.time_s >= t - TRAIL_S)
  if (points.length < 2) return
  ctx.save()
  ctx.strokeStyle = track.color === 'RED' ? RED : GREEN
  ctx.lineWidth = 2
  ctx.lineCap = 'round'
  const at = (f: (typeof points)[number]) =>
    [view.ox + (f.bbox.x + f.bbox.w / 2) * view.vw, view.oy + (f.bbox.y + f.bbox.h * 0.92) * view.vh] as const
  for (let i = 1; i < points.length; i += 1) {
    if (points[i].time_s - points[i - 1].time_s > HOLD_GAP_SEC) continue
    ctx.globalAlpha = 0.75 * Math.max(0, 1 - (t - points[i].time_s) / TRAIL_S)
    ctx.beginPath()
    ctx.moveTo(...at(points[i - 1]))
    ctx.lineTo(...at(points[i]))
    ctx.stroke()
  }
  ctx.restore()
}

/** Playback driven from outside, for pages that have their own start button and speed switch. */
export type ExternalPlayback = { playing: boolean; rate: number; onPlayingChange: (playing: boolean) => void }

export function DetectionWorkspace({ scene, playback }: { scene: DetectionScene; playback?: ExternalPlayback }) {
  const { api, token } = useApi()
  const userId = useAuth().user?.id ?? ''
  const version = scene.completedAt ?? ''
  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [data, setData] = useState<DetectionFile | null>(null)
  const [error, setError] = useState('')
  const [quality, setQuality] = useState<'preview' | 'original'>('preview')
  const [ready, setReady] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(scene.duration ?? 0)
  const [rate, setRate] = useState(1)
  const [showLabels, setShowLabels] = useState(true)
  const [showConfidence, setShowConfidence] = useState(false)
  const [showTrails, setShowTrails] = useState(true)
  const [buffering, setBuffering] = useState(false)
  const resumeAt = useRef(0)

  useEffect(() => {
    let cancelled = false
    let shown = ''
    setData(null)
    setError('')
    const key: MediaKey = { userId, sceneId: scene.id, version, kind: 'tracks' }
    const show = (json: string) => {
      if (cancelled || json === shown) return
      const file = JSON.parse(json) as DetectionFile
      shown = json
      setData({ ...file, tracks: file.tracks.map(steady) })
    }
    // Saved boxes appear at once; the server's copy replaces them only if it changed
    const saved = readCached(key).then(async (blob) => {
      if (blob) show(await blob.text())
    })
    api<{ tracks: DetectionFile }>(`/vision/scenes/${scene.id}/tracks`)
      .then(async (res) => {
        const json = JSON.stringify(res.tracks)
        await saved.catch(() => undefined)
        show(json)
        await writeCached(key, new Blob([json], { type: 'application/json' }))
      })
      .catch((err) => {
        if (!cancelled && !shown) setError(err instanceof Error ? err.message : 'Failed to load detections')
      })
    return () => {
      cancelled = true
    }
  }, [api, scene.id, userId, version])

  // The token is only read when the source changes, so a session refresh does not restart playback.
  const tokenRef = useRef(token)
  tokenRef.current = token
  const hasToken = Boolean(token)
  // Play from the browser's saved copy when there is one, otherwise stream it
  const [media, setMedia] = useState<{ video?: string; poster?: string; saved: boolean }>({ saved: false })
  useEffect(() => {
    if (!hasToken) return
    let cancelled = false
    const urls: string[] = []
    const local = async (kind: MediaKey['kind']) => {
      const blob = await readCached({ userId, sceneId: scene.id, version, kind })
      if (!blob || cancelled) return null
      urls.push(URL.createObjectURL(blob))
      return urls[urls.length - 1]
    }
    setMedia({ saved: false })
    void (async () => {
      const [video, poster] = await Promise.all([quality === 'preview' ? local('video') : null, local('poster')])
      if (cancelled) return
      setMedia({
        video: video ?? `${visionPlaybackUrl(scene.id, tokenRef.current!, quality)}&direct=1`,
        poster: poster ?? visionPlaybackUrl(scene.id, tokenRef.current!, 'thumbnail'),
        saved: Boolean(video),
      })
    })()
    return () => {
      cancelled = true
      urls.forEach((url) => URL.revokeObjectURL(url))
    }
  }, [scene.id, quality, hasToken, userId, version])
  const videoUrl = media.video
  const posterUrl = media.poster

  // Save the recording for next time, once this one is able to play
  useEffect(() => {
    if (!ready || media.saved || quality !== 'preview') return
    const abort = new AbortController()
    for (const kind of ['video', 'poster'] as const) {
      const which = kind === 'video' ? 'preview' : 'thumbnail'
      void downloadToCache({ userId, sceneId: scene.id, version, kind }, visionPlaybackUrl(scene.id, tokenRef.current!, which), abort.signal)
    }
    return () => abort.abort()
  }, [ready, media.saved, quality, scene.id, userId, version])

  const draw = useCallback(
    (at?: number) => {
      const video = videoRef.current
      const canvas = canvasRef.current
      if (!video || !canvas) return
      const t = at ?? video.currentTime
      const cw = canvas.clientWidth
      const ch = canvas.clientHeight
      // Above 1.5 the extra canvas pixels cost more than they show on thin lines.
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
      if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
        canvas.width = Math.round(cw * dpr)
        canvas.height = Math.round(ch * dpr)
      }
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, cw, ch)
      if (!data || !video.videoWidth) return

      // object-contain: the picture is letterboxed inside the element.
      const scale = Math.min(cw / video.videoWidth, ch / video.videoHeight)
      const vw = video.videoWidth * scale
      const vh = video.videoHeight * scale
      const ox = (cw - vw) / 2
      const oy = (ch - vh) / 2

      const visible = visibleAt(data.tracks, t)
      ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace'
      ctx.textBaseline = 'middle'
      // Trails first, so no line is drawn over another vehicle's label.
      if (showTrails) for (const { track } of visible) drawTrail(ctx, track, t, { ox, oy, vw, vh })
      for (const { track, bbox, confidence } of visible) {
        const red = track.color === 'RED'
        const x = ox + bbox.x * vw
        const y = oy + bbox.y * vh
        // Paused frames are drawn fully locked, so each box sits on its vehicle.
        const age = video.paused ? LOCK_ON_S : t - track.first_s
        const fade = video.paused ? 1 : Math.min(1, Math.max(0.15, (track.last_s + 0.1 - t) / 0.3))
        drawEngineFrame(ctx, { x, y, w: bbox.w * vw, h: bbox.h * vh }, red, age, t, fade)
        // Small far vehicles get a frame only, so labels do not bury the picture.
        if (!showLabels || age < LOCK_ON_S * 0.6 || bbox.w * vw < 34) continue
        // The general model often calls SUVs and rickshaws "truck" or "bus", so it does not get to name them.
        const name = track.vehicle_type ? track.label : track.label.replace(/^(TRUCK|BUS)-/, 'VEHICLE-')
        const text = showConfidence ? `${name} ${Math.round(confidence * 100)}%` : name
        const tw = ctx.measureText(text).width + 10
        const ty = y - 17 >= oy ? y - 17 : y + 3
        ctx.globalAlpha = fade
        ctx.fillStyle = red ? RED : GREEN
        ctx.beginPath()
        ctx.roundRect(x, ty, tw, 14, 3)
        ctx.fill()
        ctx.fillStyle = '#04130a'
        ctx.fillText(text, x + 5, ty + 7.5)
        ctx.globalAlpha = 1
      }
    },
    [data, showLabels, showConfidence, showTrails],
  )

  // Follow the video clock: every presented frame while playing, and after any seek or resize.
  useEffect(() => {
    const video = videoRef.current
    const canvas = canvasRef.current
    if (!video || !canvas) return
    let frame = 0
    let presented = 0
    let dead = false
    const perFrame = typeof video.requestVideoFrameCallback === 'function'
    // While playing, draw for the picture actually on screen: currentTime runs ahead of it,
    // and the error grows with the playback speed.
    const onFrame: VideoFrameRequestCallback = (_now, meta) => {
      if (dead) return
      if (!video.paused) draw(meta.mediaTime)
      presented = video.requestVideoFrameCallback(onFrame)
    }
    // Paused, seeking and resizing follow the clock instead (no new frames are presented then).
    const tick = () => {
      if (dead) return
      if (!perFrame || video.paused) draw()
      frame = requestAnimationFrame(tick)
    }
    if (perFrame) presented = video.requestVideoFrameCallback(onFrame)
    tick()
    return () => {
      dead = true
      cancelAnimationFrame(frame)
      if (perFrame) video.cancelVideoFrameCallback(presented)
    }
  }, [draw])

  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = playback?.rate ?? rate
  }, [playback?.rate, rate, videoUrl, ready])

  const wanted = playback?.playing
  useEffect(() => {
    const video = videoRef.current
    if (!video || wanted === undefined) return
    if (wanted && video.paused) void video.play().catch(() => playback?.onPlayingChange(false))
    else if (!wanted && !video.paused) video.pause()
  }, [wanted, videoUrl])

  function toggle() {
    const video = videoRef.current
    if (!video) return
    if (video.paused) void video.play().catch(() => setError('The video could not be played.'))
    else video.pause()
  }

  function seek(t: number) {
    const video = videoRef.current
    if (!video) return
    video.currentTime = t
    setTime(t)
  }

  function changeQuality(next: 'preview' | 'original') {
    if (next === quality) return
    resumeAt.current = videoRef.current?.currentTime ?? 0
    setReady(false)
    setQuality(next)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <section className="flex min-h-[360px] flex-1 flex-col overflow-hidden rounded-2xl bg-[#141414] ring-1 ring-black/10">
        <div className="relative min-h-0 flex-1 bg-black">
          <video
            ref={videoRef}
            src={videoUrl}
            poster={posterUrl}
            className="absolute inset-0 h-full w-full object-contain"
            muted
            playsInline
            preload="auto"
            onClick={toggle}
            onLoadedMetadata={(e) => {
              const v = e.currentTarget
              setDuration(v.duration)
              if (resumeAt.current) v.currentTime = resumeAt.current
              resumeAt.current = 0
            }}
            onCanPlay={() => {
              setReady(true)
              setBuffering(false)
            }}
            onWaiting={() => setBuffering(true)}
            onPlaying={() => setBuffering(false)}
            onSeeked={() => setBuffering(false)}
            onPlay={() => {
              setPlaying(true)
              playback?.onPlayingChange(true)
            }}
            onPause={() => {
              setPlaying(false)
              playback?.onPlayingChange(false)
            }}
            onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
            onError={() => {
              // Some originals (e.g. certain MOV codecs) cannot play in a browser; use the H.264 copy.
              if (quality === 'preview') setQuality('original')
              else setError('The video could not be loaded.')
            }}
          />
          <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />
          <div className="absolute right-3 top-3" title="Red means the model was unsure. It does not establish a violation.">
            <SourceBadge source="recorded" />
          </div>
          {error ? (
            <p className="absolute inset-x-3 bottom-3 rounded-lg bg-black/70 px-3 py-2 text-sm text-rose-300">{error}</p>
          ) : null}
          {!ready ? (
            // Nothing to show yet: a shimmer the size of the video
            <div className="skeleton-dark pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-4" aria-label="Loading video">
              <span className="h-14 w-14 rounded-full bg-white/10" />
              <span className="h-2.5 w-40 rounded-full bg-white/10" />
              <span className="h-2.5 w-28 rounded-full bg-white/10" />
            </div>
          ) : buffering ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center" aria-label="Buffering">
              <span className="h-10 w-10 animate-spin rounded-full border-[3px] border-white/25 border-t-white" />
            </div>
          ) : null}
        </div>

        {playback ? null : (
        <div className="flex flex-wrap items-center gap-3 border-t border-white/20 bg-[#0B1F3A] px-3 py-2.5 text-sm font-medium text-white">
          <button
            type="button"
            onClick={toggle}
            aria-label={playing ? 'Pause' : 'Play'}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-emerald-500 text-white shadow"
          >
            {playing ? <Pause className="h-3.5 w-3.5 fill-current" /> : <Play className="h-3.5 w-3.5 fill-current" />}
          </button>
          <span className="tabular-nums">
            {clock(time)} / {clock(duration)}
          </span>
          <input
            type="range"
            aria-label="Seek"
            min={0}
            max={duration || 0}
            step={0.05}
            value={Math.min(time, duration || 0)}
            onChange={(e) => seek(Number(e.target.value))}
            className="h-2 min-w-[140px] flex-1 accent-emerald-400"
          />
          <div className="flex gap-1" role="radiogroup" aria-label="Playback speed">
            {RATES.map((r) => (
              <button
                key={r}
                type="button"
                role="radio"
                aria-checked={rate === r}
                onClick={() => setRate(r)}
                className={`rounded-md px-2 py-1 ${rate === r ? 'bg-emerald-600 text-white' : 'bg-white/10 text-white/90 hover:bg-white/20'}`}
              >
                {r}×
              </button>
            ))}
          </div>
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={showLabels} onChange={(e) => setShowLabels(e.target.checked)} />
            IDs
          </label>
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={showTrails} onChange={(e) => setShowTrails(e.target.checked)} />
            Trails
          </label>
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={showConfidence} onChange={(e) => setShowConfidence(e.target.checked)} />
            Confidence
          </label>
          <button
            type="button"
            onClick={() => changeQuality(quality === 'preview' ? 'original' : 'preview')}
            className="rounded-md border border-white/40 px-2 py-1 text-white hover:bg-white/10"
          >
            {quality === 'preview' ? '720p' : 'Original'}
          </button>
        </div>
        )}
      </section>

    </div>
  )
}
