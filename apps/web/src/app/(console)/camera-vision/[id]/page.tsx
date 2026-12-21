'use client'

import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { taxStatusToOverlayColor } from '@somgov/shared'
import { Button, SourceBadge } from '@somgov/ui'
import { DetectionWorkspace, type DetectionScene } from '@/components/detection-workspace'
import VisionOverlay, { type VisionTrack, type VisionTracksFile } from '@/components/vision-overlay'
import { useApi } from '@/lib/auth'
import { visionPlaybackUrl } from '@/lib/vision-media'
import { applyTaxLookupToTracks, collectTrackPlateQueries, type TaxLookupRow } from '@/lib/vision-tax'
import { SplitSkeleton } from '@/components/skeletons'

type Scene = {
  id: string
  name: string
  cameraId: string
  cameraName?: string
  status: string
  progress: number
  duration?: number | null
  fps?: number | null
  totalVehicles?: number
  recognizedPlates?: number
  recognitionRate?: number | null
  tracksKey?: string | null
  processingDevice?: string | null
  error?: string | null
}

export default function CameraVisionScenePage() {
  const params = useParams<{ id: string }>()
  const id = params.id
  const { api, token } = useApi()
  const [scene, setScene] = useState<Scene | null>(null)
  const [tracks, setTracks] = useState<VisionTracksFile | null>(null)
  const [playing, setPlaying] = useState(true)
  const [rate, setRate] = useState(1)
  const [selected, setSelected] = useState<number | null>(null)
  const [time, setTime] = useState(0)
  const [error, setError] = useState('')

  const [videoUrl, setVideoUrl] = useState<string | null>(null)
  const polling = scene ? ['UPLOADING', 'QUEUED', 'ANALYZING'].includes(scene.status) : false

  const loadScene = useCallback(async () => {
    const res = await api<{ scene: Scene }>(`/vision/scenes/${id}`)
    setScene(res.scene)
    return res.scene
  }, [api, id])

  useEffect(() => {
    let dead = false
    ;(async () => {
      try {
        const sc = await loadScene()
        if (dead) return
        if (sc.status === 'READY' && sc.tracksKey) {
          const t = await api<{ tracks: VisionTracksFile }>(`/vision/scenes/${id}/tracks`)
          if (!dead) setTracks(t.tracks)
        }
      } catch (err) {
        if (!dead) setError(err instanceof Error ? err.message : 'Failed')
      }
    })()
    return () => {
      dead = true
    }
  }, [api, id, loadScene])

  useEffect(() => {
    if (!polling) return
    const timer = setInterval(() => {
      loadScene().catch(() => undefined)
    }, 3000)
    return () => clearInterval(timer)
  }, [polling, loadScene])

  useEffect(() => {
    if (!token || !id) return
    setVideoUrl(visionPlaybackUrl(id, token, 'playback'))
    return () => setVideoUrl(null)
  }, [id, token])

  useEffect(() => {
    if (!tracks?.tracks?.length) return
    const plates = collectTrackPlateQueries(tracks.tracks)
    if (!plates.length) return
    let cancelled = false
    api<{ results: TaxLookupRow[] }>('/vision/tax-lookup', {
      method: 'POST',
      body: JSON.stringify({ plates }),
    })
      .then((body) => {
        if (cancelled) return
        setTracks((prev) => {
          if (!prev) return prev
          return { ...prev, tracks: applyTaxLookupToTracks(prev.tracks, body.results) }
        })
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [tracks?.tracks?.length, api])

  const selectedTrack: VisionTrack | null = useMemo(() => {
    if (selected == null || !tracks) return null
    return tracks.tracks.find((t) => t.track_id === selected) || null
  }, [selected, tracks])

  // Scenes processed by vehicle detection use the same read-only player as Traffic.
  const processed = scene?.status === 'READY' && Boolean((scene as { detection?: unknown }).detection)
  if (processed) {
    return (
      <div className="flex h-[calc(100vh-4rem)] flex-col gap-3 p-4">
        <div>
          <Link href="/camera-vision" className="text-xs font-semibold uppercase tracking-[0.14em] text-[#94a3b8]">
            ← Camera Vision
          </Link>
          <h1 className="font-serif text-3xl text-[#0f172a]">{scene!.name}</h1>
        </div>
        <DetectionWorkspace scene={scene as unknown as DetectionScene} />
      </div>
    )
  }

  if (!scene && !error) {
    return (
      <div className="p-4">
        <SplitSkeleton />
      </div>
    )
  }

  return (
    <div className="flex h-[calc(100vh-4rem)] flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <Link href="/camera-vision" className="text-xs font-semibold uppercase tracking-[0.14em] text-[#94a3b8]">
            ← Camera Vision
          </Link>
          <h1 className="font-serif text-3xl text-[#0f172a]">{scene?.name || 'Scene'}</h1>
          <p className="text-xs text-[#64748b]">
            {scene?.cameraName || scene?.cameraId} · {scene?.status}
            {scene?.processingDevice ? ` · ${scene.processingDevice}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <SourceBadge source="recorded" />
          <Button size="sm" variant="ghost" className="border border-[#e2e8f0]" onClick={() => setPlaying((p) => !p)}>
            {playing ? 'Pause' : 'Play'}
          </Button>
          <select
            className="rounded-lg border border-[#e2e8f0] bg-white px-2 py-1 text-xs"
            value={rate}
            onChange={(e) => setRate(Number(e.target.value))}
          >
            <option value={0.5}>0.5×</option>
            <option value={1}>1×</option>
            <option value={2}>2×</option>
          </select>
        </div>
      </div>

      {error ? <p className="text-sm text-rose-600">{error}</p> : null}
      {polling ? (
        <p className="text-sm text-sky-800">
          Analyzing… {scene?.progress}% — overlays appear when status is READY.
        </p>
      ) : null}

      <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[1fr_320px]">
        <div className="min-h-[360px] overflow-hidden rounded-2xl border border-[#e2e8f0] bg-black">
          <VisionOverlay
            videoUrl={videoUrl}
            tracks={tracks}
            playing={playing && scene?.status === 'READY'}
            cameraLabel={scene?.cameraName || scene?.cameraId}
            selectedTrackId={selected}
            onSelectTrack={setSelected}
            playbackRate={rate}
            onTime={setTime}
          />
        </div>

        <aside className="overflow-auto rounded-2xl border border-[#e2e8f0] bg-white p-4">
          <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-[#94a3b8]">Selected vehicle</h2>
          {selectedTrack ? (
            <div className="mt-3 space-y-2 text-sm text-[#0f172a]">
              <div>
                <span className="text-[#94a3b8]">Plate</span>
                <div className="font-mono text-lg font-semibold tracking-wide">{selectedTrack.plate || '—'}</div>
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div>
                  <div className="text-[#94a3b8]">Track ID</div>
                  <div>{selectedTrack.track_id}</div>
                </div>
                <div>
                  <div className="text-[#94a3b8]">Class</div>
                  <div>{selectedTrack.class || '—'}</div>
                </div>
                <div>
                  <div className="text-[#94a3b8]">OCR conf</div>
                  <div>
                    {selectedTrack.plate_confidence != null
                      ? `${Math.round(selectedTrack.plate_confidence * 100)}%`
                      : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[#94a3b8]">Tax</div>
                  <div
                    style={{
                      color:
                        taxStatusToOverlayColor(selectedTrack.tax_status) === 'GREEN'
                          ? '#16a34a'
                          : taxStatusToOverlayColor(selectedTrack.tax_status) === 'RED'
                            ? '#dc2626'
                            : '#0284c7',
                    }}
                  >
                    {selectedTrack.tax_status || 'UNKNOWN'} → {taxStatusToOverlayColor(selectedTrack.tax_status)}
                  </div>
                </div>
              </div>
              <p className="text-[11px] text-[#94a3b8]">
                Detections do not establish a tax or legal violation. Licence status is separate.
              </p>
            </div>
          ) : (
            <p className="mt-3 text-sm text-[#64748b]">Select a track from the list.</p>
          )}

          <h2 className="mt-6 text-xs font-bold uppercase tracking-[0.14em] text-[#94a3b8]">Tracks @ {time.toFixed(1)}s</h2>
          <ul className="mt-2 max-h-[40vh] space-y-1 overflow-auto text-sm">
            {(tracks?.tracks || []).map((tr) => (
              <li key={tr.track_id}>
                <button
                  type="button"
                  className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left hover:bg-[#f8fafc] ${
                    selected === tr.track_id ? 'bg-[#f1f5f9]' : ''
                  }`}
                  onClick={() => setSelected(tr.track_id)}
                >
                  <span className="font-mono text-xs">{tr.plate || `track ${tr.track_id}`}</span>
                  <span className="text-[10px] uppercase text-[#94a3b8]">{tr.class}</span>
                </button>
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </div>
  )
}