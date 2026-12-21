'use client'

import dynamic from 'next/dynamic'
import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Play, Square } from 'lucide-react'
import { toast } from 'sonner'
import { FancySelect } from '@somgov/ui'
import { advancePlayback, newPlaybackState, type PlaybackState, type TrafficEvent } from '@somgov/shared'
import type { VisionTracksFile } from '@/components/vision-overlay'
import { useApi } from '@/lib/auth'
import { useI18n } from '@/lib/i18n'
import { visionPlaybackUrl } from '@/lib/vision-media'
import { applyTaxLookupToTracks, collectTrackPlateQueries, type TaxLookupRow } from '@/lib/vision-tax'

const VisionOverlay = dynamic(() => import('@/components/vision-overlay'), { ssr: false })

type Scene = {
  id: string
  name: string
  cameraId: string
  cameraName?: string
  status: string
  /** False for prepared uploads (video + events, no analysis tracks). */
  hasTracks?: boolean
  hasEvents?: boolean
  eventCount?: number | null
  error?: string | null
}

function fmtClock(seconds: number) {
  const s = Math.max(0, Math.floor(seconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/**
 * Traffic playback.
 * - Prepared upload (no tracks): stored video plays on loop; its events JSON syncs to the video clock.
 * - Legacy scene with analysis tracks: overlay playback, unchanged.
 * Nothing here waits on a worker or shows analysis progress.
 */
export default function TrafficPage() {
  const { api, token } = useApi()
  const { t } = useI18n()
  const videoRef = useRef<HTMLVideoElement>(null)
  const [scenes, setScenes] = useState<Scene[]>([])
  const [scenesLoaded, setScenesLoaded] = useState(false)
  const [sceneId, setSceneId] = useState('')
  const [monitoring, setMonitoring] = useState(false)
  const [tracks, setTracks] = useState<VisionTracksFile | null>(null)
  const [videoUrl, setVideoUrl] = useState<string | null>(null)
  const [videoReady, setVideoReady] = useState(false)
  const [time, setTime] = useState(0)
  const [error, setError] = useState('')
  const [rate, setRate] = useState(1)
  const [events, setEvents] = useState<TrafficEvent[]>([])
  const playbackRef = useRef<PlaybackState>(newPlaybackState())
  
  const loadScenes = useCallback(async () => {
    try {
      const res = await api<{ scenes: Scene[] }>('/vision/scenes')
      // Only finished scenes are listed. Uploads in progress never appear here.
      const rows = (res.scenes || []).filter((s) => {
        const st = String(s.status || '').toUpperCase()
        return st === 'READY' || st === 'FAILED'
      })
      setScenes(rows)
      setScenesLoaded(true)
      setSceneId((prev) => {
        if (prev && rows.some((s) => s.id === prev)) return prev
        const ready = rows.find((s) => String(s.status).toUpperCase() === 'READY')
        return ready?.id || rows[0]?.id || ''
      })
      setError('')
    } catch (err) {
      setScenesLoaded(true)
      setError(err instanceof Error ? err.message : 'Failed to load scenes')
    }
  }, [api])

  useEffect(() => {
    loadScenes()
  }, [loadScenes])

  const active = scenes.find((s) => s.id === sceneId)
  const activeStatus = String(active?.status || '').toUpperCase()
  const isReady = activeStatus === 'READY'
  const eventsMode = isReady && active?.hasTracks === false

  // Reset the player whenever the selected scene changes.
  useEffect(() => {
    setMonitoring(false)
    setTime(0)
    setTracks(null)
    setEvents([])
    playbackRef.current = newPlaybackState()
    setVideoUrl(null)
    setVideoReady(false)
    setError('')
  }, [sceneId])

  // Prepared upload: load events, refresh tax colours from the registry, then point the video at the stored file.
  useEffect(() => {
    if (!sceneId || !token || !eventsMode) return
    let cancelled = false
    ;(async () => {
      try {
        const res = await api<{ events: TrafficEvent[] }>(`/vision/scenes/${sceneId}/events`)
        if (cancelled) return
        const list = res.events || []
        const plates = [...new Set(list.map((e) => e.plateNumber).filter((p): p is string => Boolean(p)))]
        let taxByPlate = new Map<string, string | null>()
        if (plates.length) {
          const tax = await api<{ results: { ocrPlate: string; taxStatus: string | null }[] }>('/vision/tax-lookup', {
            method: 'POST',
            body: JSON.stringify({ plates, sceneId, source: 'recorded' }),
          })
          if (cancelled) return
          taxByPlate = new Map(tax.results.map((r) => [r.ocrPlate, r.taxStatus]))
        }
        // Tax colour always comes from the registry lookup, never from the events file.
        setEvents(list.map((e) => (e.plateNumber ? { ...e, taxStatus: taxByPlate.get(e.plateNumber) ?? null } : e)))
        setVideoUrl(visionPlaybackUrl(sceneId, token, 'playback'))
        setError('')
      } catch (err) {
        if (cancelled) return
        setError(err instanceof Error ? err.message : 'Failed to open scene')
      }
    })()
    return () => {
      cancelled = true
      setVideoUrl(null)
    }
  }, [api, sceneId, token, eventsMode])

  // Legacy scenes with analysis tracks.
  useEffect(() => {
    if (!sceneId || !token || !isReady || eventsMode) return
    let cancelled = false
    ;(async () => {
      try {
        const tfile = await api<{ tracks: VisionTracksFile }>(`/vision/scenes/${sceneId}/tracks`)
        if (cancelled) return
        setTracks(tfile.tracks)
        const plates = collectTrackPlateQueries(tfile.tracks.tracks || [])
        if (plates.length) {
          const tax = await api<{ results: TaxLookupRow[] }>('/vision/tax-lookup', {
            method: 'POST',
            body: JSON.stringify({ plates, sceneId, source: 'recorded' }),
          })
          if (cancelled) return
          setTracks({ ...tfile.tracks, tracks: applyTaxLookupToTracks(tfile.tracks.tracks, tax.results) })
        }
        setVideoUrl(visionPlaybackUrl(sceneId, token, 'playback'))
        setError('')
      } catch (err) {
        if (cancelled) return
        setError(err instanceof Error ? err.message : 'Failed to open scene')
      }
    })()
    return () => {
      cancelled = true
      setVideoUrl(null)
    }
  }, [api, sceneId, token, isReady, eventsMode])

  // Start/stop the video with the monitor button.
  useEffect(() => {
    const v = videoRef.current
    if (!v || !videoUrl || !eventsMode) return
    if (monitoring) {
      void v.play().catch(() => setError('Press Start again to play the video.'))
    } else {
      v.pause()
    }
  }, [monitoring, videoUrl, eventsMode])

  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = rate
  }, [rate, videoUrl])

  // Sync alerts to the video clock. Runs only while monitoring (video playing).
  useEffect(() => {
    if (!eventsMode || !monitoring || !events.length) return
    const { fire, state } = advancePlayback(events, playbackRef.current, time)
    playbackRef.current = state
    for (const e of fire) {
      toast(`${fmtClock(e.timestamp)} · ${e.plateNumber ?? 'Unreadable plate'}`, {
        description: e.taxStatus ? `Tax: ${e.taxStatus} · Detections do not establish a violation.` : 'Detections do not establish a violation.',
      })
    }
  }, [time, eventsMode, monitoring, events])

  const videoLoading = !videoReady

  return (
    <div className="flex h-[calc(100vh-4rem)] flex-col gap-3 p-4">
      <header className="flex w-full shrink-0 flex-wrap items-end justify-between gap-3 rounded-3xl border border-[#e2e8f0] bg-white/90 px-4 py-3 shadow-[0_10px_40px_rgba(15,23,42,0.07)] backdrop-blur sm:px-5">
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[#94a3b8]">Camera</span>
          {!scenesLoaded ? (
            <div className="flex flex-col gap-1.5" aria-hidden>
              <div className="h-3 w-16 animate-pulse rounded bg-[#e2e8f0]" />
              <div className="h-12 w-[280px] animate-pulse rounded-2xl bg-[#e2e8f0]" />
            </div>
          ) : scenes.length ? (
            <FancySelect
              value={sceneId}
              onValueChange={setSceneId}
              placeholder="Select camera"
              triggerClassName="h-12 min-w-[280px] max-w-[360px] rounded-2xl border-[#e2e8f0] bg-[#f8fafc] px-4 font-medium shadow-none transition hover:border-[#cbd5e1] hover:bg-white focus:ring-[#0f172a]/10"
              options={scenes.map((s) => ({
                value: s.id,
                label: (
                  <span className="flex flex-col items-start gap-0.5 py-0.5 text-left">
                    <span className="font-medium text-[#0f172a]">
                      {s.name}
                      <span className="ml-2 text-[10px] font-semibold uppercase tracking-wide text-[#64748b]">
                        {statusLabel(s.status)}
                      </span>
                    </span>
                    <span className="text-[11px] text-[#94a3b8]">{s.cameraName || s.cameraId}</span>
                  </span>
                ),
              }))}
            />
          ) : (
            <span className="py-3 text-sm text-[#94a3b8]">No cameras uploaded</span>
          )}
        </div>

        <div className="flex shrink-0 items-end gap-3">
          <div className="flex flex-col gap-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[#94a3b8]">Speed</span>
            <div role="radiogroup" aria-label="Playback speed" className="flex h-12 items-center rounded-2xl bg-[#f1f5f9] p-1">
              {[0.5, 1, 2].map((v) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={rate === v}
                  onClick={() => setRate(v)}
                  className={`h-10 min-w-[56px] rounded-xl px-3 text-sm font-semibold transition ${
                    rate === v ? 'bg-white text-[#0f172a] shadow-sm' : 'text-[#64748b] hover:text-[#0f172a]'
                  }`}
                >
                  {v}×
                </button>
              ))}
            </div>
          </div>
          <button
            type="button"
            disabled={!sceneId || !videoUrl || !isReady}
            onClick={() => setMonitoring((m) => !m)}
            className={`inline-flex h-12 items-center gap-2 rounded-2xl px-6 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
              monitoring
                ? 'border border-[#e5e7eb] bg-[#f8fafc] text-[#0f172a] hover:bg-[#f1f5f9]'
                : 'bg-[#0f172a] text-white hover:bg-[#1e293b]'
            }`}
          >
            {monitoring ? <Square className="h-3.5 w-3.5 fill-current" /> : <Play className="h-3.5 w-3.5" />}
            {monitoring ? t('monitor.stop') : t('monitor.start')}
          </button>
        </div>
      </header>

      {error ? <p className="text-sm text-rose-600">{error}</p> : null}

      <div className="flex min-h-0 flex-1">
        {/* Player */}
        <section className="flex min-h-0 w-full flex-col overflow-hidden rounded-3xl bg-[#0b1220] shadow-[0_18px_50px_rgba(15,23,42,0.25)] ring-1 ring-white/10">
          <div className="relative min-h-0 flex-1 bg-black">
            {activeStatus === 'FAILED' ? (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-black/90 px-6 text-center">
                <p className="text-sm font-medium text-rose-300">This scene could not be opened</p>
                <p className="max-w-md text-xs text-[#94a3b8]">{active?.error || 'Unknown error'}</p>
                <Link href="/camera-vision" className="text-sm font-semibold text-white underline">
                  Open Camera Vision
                </Link>
              </div>
            ) : null}

            {eventsMode && isReady ? (
              <>
                <video
                  ref={videoRef}
                  src={videoUrl ?? undefined}
                  className={`absolute inset-0 h-full w-full object-contain transition-opacity duration-500 ${
                    videoReady ? 'opacity-100' : 'opacity-0'
                  }`}
                  loop
                  muted
                  playsInline
                  preload="auto"
                  onCanPlay={() => setVideoReady(true)}
                  onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
                  onError={() => setError('The video could not be loaded. Check that the upload finished.')}
                />
                {videoLoading ? (
                  <div className="absolute inset-0 p-6" aria-hidden>
                    <div className="h-full w-full animate-pulse rounded-2xl bg-white/[0.06]" />
                  </div>
                ) : null}
              </>
            ) : null}

            {!eventsMode && isReady && videoUrl ? (
              <div className="absolute inset-0">
                <VisionOverlay
                  videoUrl={videoUrl}
                  tracks={tracks}
                  playing={monitoring}
                  cameraLabel={active?.cameraName || active?.cameraId}
                  playbackRate={rate}
                  feedMode="recorded"
                  className="h-full"
                  onTime={setTime}
                  onReady={() => setVideoReady(true)}
                  onError={(message) => setError(message)}
                />
              </div>
            ) : null}
          </div>

        </section>
      </div>
    </div>
  )
}

function statusLabel(status: string) {
  const s = String(status || '').toUpperCase()
  if (s === 'READY') return 'Ready'
  if (s === 'FAILED') return 'Failed'
  return s || 'Unknown'
}
