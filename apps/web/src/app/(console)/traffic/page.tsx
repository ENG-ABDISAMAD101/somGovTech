'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { FancySelect } from '@somgov/ui'
import { Play, Square } from 'lucide-react'
import { DetectionWorkspace, type DetectionScene } from '@/components/detection-workspace'
import { useApi, useAuth } from '@/lib/auth'
import { readList, writeList } from '@/lib/media-cache'

/**
 * Traffic monitoring: cameras whose recordings have already been processed.
 * Read-only by design: no upload, no jobs, no inference.
 */
export default function TrafficPage() {
  const { api } = useApi()
  const { user } = useAuth()
  const [scenes, setScenes] = useState<DetectionScene[] | null>(null)
  const [sceneId, setSceneId] = useState('')
  const [error, setError] = useState('')
  const [monitoring, setMonitoring] = useState(false)
  const [rate, setRate] = useState(1)

  const userId = user?.id ?? ''
  const show = useCallback((list: DetectionScene[]) => {
    setScenes(list)
    const wanted = new URLSearchParams(window.location.search).get('scene')
    setSceneId((prev) => {
      const pick = prev || wanted || ''
      return list.some((s) => s.id === pick) ? pick : list[0]?.id || ''
    })
  }, [])

  // The camera list from the last visit shows at once while the current one loads
  useEffect(() => {
    const saved = userId ? readList<DetectionScene[]>('processed', userId) : null
    if (saved?.length) show(saved)
  }, [userId, show])

  const load = useCallback(async () => {
    try {
      const res = await api<{ scenes: DetectionScene[] }>('/vision/processed')
      show(res.scenes)
      if (userId) writeList('processed', userId, res.scenes)
      setError('')
    } catch (err) {
      // Keep the loading state: a failed request does not mean there are no recordings.
      setError(`${err instanceof Error ? err.message : 'Failed to load cameras'}. Trying again…`)
    }
  }, [api, show, userId])

  useEffect(() => {
    load()
  }, [load])

  // Retry until the list arrives, for example while the API is restarting.
  useEffect(() => {
    if (scenes !== null || !error) return
    const timer = window.setInterval(load, 4000)
    return () => window.clearInterval(timer)
  }, [scenes, error, load])

  const active = scenes?.find((s) => s.id === sceneId)

  return (
    <div className="flex h-[calc(100vh-4rem)] flex-col gap-3 p-4">
      <header className="flex w-full shrink-0 flex-wrap items-end justify-between gap-3 rounded-3xl border border-[#e2e8f0] bg-white/90 px-4 py-3 shadow-[0_10px_40px_rgba(15,23,42,0.07)] backdrop-blur sm:px-5">
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[#94a3b8]">Camera</span>
          {scenes === null ? (
            <div className="h-12 w-[280px] animate-pulse rounded-2xl bg-[#e2e8f0]" aria-hidden />
          ) : scenes.length ? (
            <FancySelect
              value={sceneId}
              onValueChange={(id) => {
                setMonitoring(false)
                setSceneId(id)
              }}
              placeholder="Select camera"
              triggerClassName="h-12 min-w-[280px] max-w-[360px] rounded-2xl border-[#e2e8f0] bg-[#f8fafc] px-4 font-medium shadow-none transition hover:border-[#cbd5e1] hover:bg-white focus:ring-[#0f172a]/10"
              options={scenes.map((s) => ({
                value: s.id,
                label: (
                  <span className="flex flex-col items-start py-0.5 text-left">
                    <span className="font-medium text-[#0f172a]">{s.cameraName || s.cameraId}</span>
                    <span className="text-[11px] text-[#94a3b8]">{s.name}</span>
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
            disabled={!active}
            onClick={() => setMonitoring((m) => !m)}
            className={`inline-flex h-12 items-center gap-2 rounded-2xl px-6 text-sm font-semibold shadow-sm transition disabled:cursor-not-allowed disabled:opacity-40 ${
              monitoring
                ? 'border border-[#e2e8f0] bg-white text-[#0f172a] hover:bg-[#f8fafc]'
                : 'bg-gradient-to-r from-[#0f172a] to-[#1e3a5f] text-white hover:brightness-110'
            }`}
          >
            {monitoring ? <Square className="h-3.5 w-3.5 fill-current" /> : <Play className="h-3.5 w-3.5 fill-current" />}
            {monitoring ? 'Stop monitoring' : 'Start monitoring'}
          </button>
        </div>
      </header>

      {error ? <p className="text-sm text-rose-600">{error}</p> : null}

      {scenes === null ? (
        <div className="skeleton flex-1 rounded-2xl" aria-hidden />
      ) : active ? (
        <DetectionWorkspace
          key={active.id}
          scene={active}
          playback={{ playing: monitoring, rate, onPlayingChange: setMonitoring }}
        />
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-[#cbd5e1] bg-white text-sm text-[#64748b]">
          No processed recordings yet.
          {user?.role === 'TRAFFIC_USER' ? null : (
            <Link href="/camera-vision" className="font-semibold text-[#0f172a] underline">
              Upload one in Camera Vision
            </Link>
          )}
        </div>
      )}
    </div>
  )
}
