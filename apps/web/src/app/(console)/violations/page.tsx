'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Eye, Film, Play, ScanSearch, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { FancySelect } from '@somgov/ui'
import { useApi } from '@/lib/auth'
import { visionPlaybackUrl } from '@/lib/vision-media'

type Scene = { id: string; name: string; cameraName?: string; status: string }
type Moment = { startSec: number; endSec: number; confidence: number; reason: string; thumbnail: string }
type ScanResult = {
  sceneId: string
  query: string
  mode: 'see' | 'happens'
  intervalSec: number
  framesJudged: number
  framesSkipped: number
  moments: Moment[]
  note: string
}

const EXAMPLES = [
  'a person walking on the road',
  'a bajaj stopped in the lane',
  'two vehicles close together',
  'a vehicle driving the wrong way',
]

const INTERVALS = [
  { value: '2', label: 'Every 2 s · finer' },
  { value: '5', label: 'Every 5 s · balanced' },
  { value: '10', label: 'Every 10 s · quick' },
]

function fmtClock(seconds: number) {
  const s = Math.max(0, Math.floor(seconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export default function ViolationsPage() {
  const { api, token } = useApi()
  const [scenes, setScenes] = useState<Scene[]>([])
  const [sceneId, setSceneId] = useState('')
  const [query, setQuery] = useState('')
  const [mode, setMode] = useState<'see' | 'happens'>('happens')
  const [interval, setIntervalValue] = useState('5')
  const [scanning, setScanning] = useState(false)
  const [result, setResult] = useState<ScanResult | null>(null)
  const [error, setError] = useState('')
  const [videoTime, setVideoTime] = useState(0)
  const videoRef = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    api<{ scenes: Scene[] }>('/vision/scenes')
      .then((body) => {
        const ready = body.scenes.filter((s) => s.status === 'READY')
        setScenes(ready)
        if (ready[0]) setSceneId(ready[0].id)
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load footage'))
  }, [api])

  const scene = scenes.find((s) => s.id === sceneId) ?? null
  const videoUrl = scene && token ? visionPlaybackUrl(scene.id, token, 'playback') : null
  const frameEstimate = useMemo(() => {
    const seconds = Number(interval)
    return 'Sampling one frame every ' + seconds + ' s across the footage.'
  }, [interval])

  async function scan() {
    if (!scene || !query.trim()) return
    setScanning(true)
    setError('')
    setResult(null)
    try {
      const body = await api<ScanResult>('/violations/scan', {
        method: 'POST',
        body: JSON.stringify({
          sceneId: scene.id,
          query: query.trim(),
          mode,
          intervalSec: Number(interval),
          maxFrames: 60,
        }),
      })
      setResult(body)
      if (!body.moments.length) toast('No candidate moments found for this description.')
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Scan failed'
      setError(message)
      toast.error(message)
    } finally {
      setScanning(false)
    }
  }

  function jumpTo(seconds: number) {
    const video = videoRef.current
    if (!video) return
    video.currentTime = seconds
    void video.play().catch(() => undefined)
  }

  return (
    <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#8B8F96]">Violation finder</p>
          <h1 className="mt-1 font-serif text-3xl tracking-tight text-[#111827] sm:text-4xl">Find the moment</h1>
          <p className="mt-1 max-w-2xl text-sm text-[#6b7280]">
            Describe what to look for. The AI checks frames from the footage and lists candidate moments. A candidate is not a violation finding.
          </p>
        </div>
        <span className="inline-flex items-center gap-2 rounded-full border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800">
          <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
          Candidates only · an officer reviews each one
        </span>
      </header>

      <div className="grid gap-5 xl:grid-cols-[1fr_400px]">
        <section className="overflow-hidden rounded-3xl bg-slate-950 shadow-xl ring-1 ring-slate-900/10">
          <div className="relative aspect-video bg-black">
            {videoUrl ? (
              <video
                ref={videoRef}
                src={videoUrl}
                className="h-full w-full object-contain"
                controls
                playsInline
                onTimeUpdate={(e) => setVideoTime(e.currentTarget.currentTime)}
              />
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-slate-400">
                {scenes.length ? 'Choose footage to start' : 'No ready footage yet'}
              </div>
            )}
            <span className="absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-full bg-black/60 px-2.5 py-1 text-[11px] font-semibold text-white backdrop-blur">
              <Film className="h-3 w-3" aria-hidden />
              {scene ? `Recorded · ${scene.cameraName || scene.name}` : 'Recorded'}
            </span>
            <span className="absolute right-3 top-3 rounded-full bg-black/60 px-2.5 py-1 font-mono text-[11px] text-white backdrop-blur">
              {fmtClock(videoTime)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3 px-5 py-3 text-xs text-slate-400">
            <span>{scene ? scene.name : ''}</span>
            <span>Candidate matches are not violations</span>
          </div>
        </section>

        <aside className="flex flex-col gap-4 rounded-3xl border border-[#E5E7EB] bg-white p-5 shadow-sm">
          <div>
            <label htmlFor="footage" className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#8B8F96]">
              Footage
            </label>
            <div className="mt-2">
              <FancySelect
                value={sceneId}
                onValueChange={setSceneId}
                placeholder="Choose footage"
                triggerClassName="h-11 w-full rounded-2xl border-[#e2e8f0] bg-[#f8fafc] px-4 font-medium shadow-none"
                options={scenes.map((s) => ({ value: s.id, label: s.cameraName ? `${s.cameraName} · ${s.name}` : s.name }))}
              />
            </div>
          </div>

          <div>
            <label htmlFor="query" className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#8B8F96]">
              What to look for
            </label>
            <textarea
              id="query"
              rows={3}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find the moment when…"
              className="mt-2 w-full resize-none rounded-2xl border border-[#E5E7EB] bg-[#F7F8FA] px-4 py-3 text-base text-[#111827] outline-none transition focus:border-[#0f172a] focus:bg-white focus:ring-4 focus:ring-[#0f172a]/10"
            />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {EXAMPLES.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => setQuery(example)}
                  className="rounded-full border border-[#E5E7EB] bg-white px-2.5 py-1 text-xs text-[#374151] transition hover:border-[#cbd5e1] hover:bg-[#f8fafc]"
                >
                  {example}
                </button>
              ))}
            </div>
          </div>

          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#8B8F96]">Kind of match</p>
            <div role="radiogroup" aria-label="Kind of match" className="mt-2 grid grid-cols-2 gap-1 rounded-2xl bg-[#F3F4F6] p-1">
              {(
                [
                  { value: 'see', title: 'Something you can see', hint: 'An object or person in frame' },
                  { value: 'happens', title: 'Something that happens', hint: 'An action in the scene' },
                ] as const
              ).map((option) => {
                const selected = mode === option.value
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setMode(option.value)}
                    className={`rounded-xl px-3 py-2 text-left transition ${selected ? 'bg-white text-[#111827] shadow-sm' : 'text-[#6b7280] hover:text-[#111827]'}`}
                  >
                    <span className="block text-sm font-semibold">{option.title}</span>
                    <span className="block text-[11px] text-[#9CA3AF]">{option.hint}</span>
                  </button>
                )
              })}
            </div>
          </div>

          <div>
            <label htmlFor="interval" className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#8B8F96]">
              Check frequency
            </label>
            <div className="mt-2">
              <FancySelect
                value={interval}
                onValueChange={setIntervalValue}
                placeholder="Choose frequency"
                triggerClassName="h-11 w-full rounded-2xl border-[#e2e8f0] bg-[#f8fafc] px-4 font-medium shadow-none"
                options={INTERVALS}
              />
            </div>
            <p className="mt-1.5 text-xs text-[#9CA3AF]">{frameEstimate} Up to 60 frames per scan.</p>
          </div>

          <button
            type="button"
            onClick={scan}
            disabled={!scene || !query.trim() || scanning}
            className="inline-flex h-12 items-center justify-center gap-2 rounded-2xl bg-[#0f172a] text-sm font-semibold text-white shadow-[0_10px_30px_rgba(15,23,42,0.25)] transition hover:bg-[#1e293b] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <ScanSearch className="h-4 w-4" aria-hidden />
            {scanning ? 'Scanning frames…' : 'Scan footage'}
          </button>

          {error ? <p className="text-sm text-rose-600">{error}</p> : null}
        </aside>
      </div>

      <section className="rounded-3xl border border-[#E5E7EB] bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[#0f172a]" aria-hidden />
            <h2 className="text-sm font-semibold text-[#111827]">Candidate moments</h2>
          </div>
          {result ? (
            <span className="text-xs text-[#6b7280]">
              {result.framesJudged} frames checked
              {result.framesSkipped ? ` · ${result.framesSkipped} skipped` : ''} · {result.moments.length} found
            </span>
          ) : null}
        </div>

        {scanning ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true" aria-label="Scanning">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="animate-pulse overflow-hidden rounded-2xl bg-white ring-1 ring-slate-900/5">
                <div className="aspect-video bg-slate-200" />
                <div className="space-y-2 p-4">
                  <div className="h-3 w-24 rounded bg-slate-200" />
                  <div className="h-3 w-full rounded bg-slate-100" />
                </div>
              </div>
            ))}
          </div>
        ) : null}

        {!scanning && !result ? (
          <div className="flex flex-col items-center gap-2 py-10 text-center">
            <Eye className="h-6 w-6 text-[#9CA3AF]" aria-hidden />
            <p className="text-sm text-[#6b7280]">Describe what to look for, then scan the footage.</p>
          </div>
        ) : null}

        {!scanning && result && !result.moments.length ? (
          <p className="py-8 text-center text-sm text-[#6b7280]">No candidate moments matched this description.</p>
        ) : null}

        {!scanning && result && result.moments.length ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {result.moments.map((moment) => (
              <article key={`${moment.startSec}-${moment.endSec}`} className="group overflow-hidden rounded-2xl bg-white ring-1 ring-slate-900/10 transition hover:-translate-y-0.5 hover:shadow-lg">
                <div className="relative aspect-video bg-black">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`data:image/jpeg;base64,${moment.thumbnail}`} alt={`Candidate at ${fmtClock(moment.startSec)}`} className="h-full w-full object-cover" />
                  <span className="absolute left-2 top-2 rounded-full bg-black/70 px-2 py-0.5 font-mono text-[11px] text-white">
                    {fmtClock(moment.startSec)} – {fmtClock(moment.endSec)}
                  </span>
                  <span className="absolute right-2 top-2 rounded-full bg-amber-400 px-2 py-0.5 text-[11px] font-semibold text-slate-900">
                    Candidate
                  </span>
                </div>
                <div className="space-y-2 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#111827]">Confidence {Math.round(moment.confidence * 100)}%</span>
                    <div className="h-1.5 w-24 overflow-hidden rounded-full bg-slate-100">
                      <div className="h-full rounded-full bg-[#0f172a]" style={{ width: `${Math.round(moment.confidence * 100)}%` }} />
                    </div>
                  </div>
                  <p className="text-xs leading-5 text-[#4b5563]">{moment.reason || 'The frame matched the description.'}</p>
                  <button
                    type="button"
                    onClick={() => jumpTo(moment.startSec)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0f172a] underline-offset-4 hover:underline"
                  >
                    <Play className="h-3 w-3" aria-hidden />
                    Play from {fmtClock(moment.startSec)}
                  </button>
                </div>
              </article>
            ))}
          </div>
        ) : null}

        {result ? <p className="mt-4 text-[11px] text-[#9CA3AF]">{result.note}</p> : null}
      </section>
    </div>
  )
}
