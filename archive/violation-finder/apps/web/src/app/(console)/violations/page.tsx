'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Film, Play, Send, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { FancySelect } from '@somgov/ui'
import { CaseUploadDialog } from '@/components/case-upload-dialog'
import { uploadCaseFile } from '@/lib/case-upload'
import { API, useApi } from '@/lib/auth'

/** A case clip that is still being sent. It plays from the local file until the server copy is saved. */
type PendingUpload = {
  name: string
  localUrl: string
  percent: number
  saving: boolean
  abort: () => void
}

type Clip = {
  key: string
  /** Small 360p copy for playback. Null for footage uploaded before playback copies existed. */
  previewKey: string | null
  name: string
  sizeBytes: number | null
  uploadedAt: string | null
}
type Mode = 'see' | 'happens'
type CaseCategory = { id: string; label: string; examples: readonly string[] }
type StripFrame = { tSec: number; confidence: number; thumbnail: string | null }
type Moment = {
  rank: number
  startSec: number
  endSec: number
  confidence: number
  reason: string
  thumbnail: string
  strip?: StripFrame[]
}
type ScanResult = {
  query: string
  mode: Mode
  category: string
  durationSec: number
  intervalSec: number
  framesJudged: number
  framesSkipped: number
  timeline: Array<{ tSec: number; confidence: number; match: boolean }>
  moments: Moment[]
  note: string
}


const FREQUENCIES = [
  { value: 'auto', label: 'Auto · covers the whole video' },
  { value: '2', label: 'Every 2 s · finer' },
  { value: '5', label: 'Every 5 s · balanced' },
  { value: '10', label: 'Every 10 s · quick' },
]

const pad = (n: number) => String(n).padStart(2, '0')

/** m:ss, or h:mm:ss for long footage. */
function fmtClock(seconds: number) {
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`
}

/** Big playhead: hh:mm:ss.t */
function fmtTimer(seconds: number) {
  const s = Math.max(0, seconds)
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(Math.floor(s % 60))}.${Math.floor((s * 10) % 10)}`
}

function fmtSize(bytes: number | null) {
  if (!bytes) return ''
  return bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`
}

const FILM_EDGE: CSSProperties = {
  backgroundImage:
    'repeating-linear-gradient(90deg, #ffffff 0 10px, transparent 10px 22px)',
  backgroundSize: '100% 10px',
  backgroundRepeat: 'repeat-x',
  backgroundPosition: 'center top',
}

/** Placeholder shown over the player while the footage is still loading. */
function VideoSkeleton({ label = 'Loading footage…' }: { label?: string }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-5 bg-slate-900" role="status" aria-label={label}>
      <div className="skeleton-dark h-16 w-16 rounded-2xl" />
      <div className="flex w-64 flex-col gap-2">
        <div className="skeleton-dark h-2.5 rounded-full" />
        <div className="skeleton-dark h-2.5 w-3/4 rounded-full" />
      </div>
      <p className="text-xs font-medium text-slate-400">{label}</p>
    </div>
  )
}

export default function ViolationsPage() {
  const { api, token } = useApi()
  const [clips, setClips] = useState<Clip[]>([])
  const [loadingClips, setLoadingClips] = useState(true)
  const [selectedKey, setSelectedKey] = useState('')
  const [uploadOpen, setUploadOpen] = useState(false)
  const [pending, setPending] = useState<PendingUpload | null>(null)
  const [categories, setCategories] = useState<CaseCategory[]>([])
  const [category, setCategory] = useState('general')
  const [draft, setDraft] = useState('')
  const [mode, setMode] = useState<Mode>('happens')
  const [frequency, setFrequency] = useState('auto')
  const [scanning, setScanning] = useState(false)
  const [result, setResult] = useState<ScanResult | null>(null)
  const [selectedRank, setSelectedRank] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [videoTime, setVideoTime] = useState(0)
  const [duration, setDuration] = useState(0)
  // True once the browser has the first frame; the skeleton shows until then.
  const [videoReady, setVideoReady] = useState(false)
  const [videoFailed, setVideoFailed] = useState(false)
  // The case whose playback copy is being made, and the cases already tried (so a failure does not loop).
  const [preparingKey, setPreparingKey] = useState('')
  const attemptedPreview = useRef<Set<string>>(new Set())
  const [playingFrom, setPlayingFrom] = useState<number | null>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)

  const loadClips = useCallback(async (): Promise<Clip[] | null> => {
    try {
      const body = await api<{ clips: Clip[] }>('/violations/footage')
      setClips(body.clips)
      return body.clips
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not load footage')
      return null
    } finally {
      setLoadingClips(false)
    }
  }, [api])

  useEffect(() => {
    loadClips().then((list) => {
      if (list?.[0]) setSelectedKey(list[0].key)
    })
    api<{ categories: CaseCategory[] }>('/violations/categories')
      .then((body) => setCategories(body.categories))
      .catch(() => setCategories([]))
  }, [api, loadClips])

  const clip = clips.find((c) => c.key === selectedKey) ?? null
  const serverUrl = useMemo(() => {
    if (!clip || !token) return null
    // Play the small copy when there is one; the scan always reads clip.key (the original).
    return `${API}/violations/footage/media?${new URLSearchParams({ key: clip.previewKey ?? clip.key, access_token: token }).toString()}`
  }, [clip, token])
  // While a clip is still being sent, the local file plays at once.
  // A case with no playback copy gets one before it plays, so the page never streams the large original.
  const clipKey = clip?.key ?? ''
  const clipPreview = clip?.previewKey ?? null
  const preparing = Boolean(clip && !clipPreview && preparingKey === clipKey)
  const videoUrl = preparing ? null : (serverUrl ?? pending?.localUrl ?? null)
  useEffect(() => {
    if (!clipKey || clipPreview || attemptedPreview.current.has(clipKey)) return
    attemptedPreview.current.add(clipKey)
    setPreparingKey(clipKey)
    api<{ previewKey: string }>(`/violations/cases/${clipKey.split('/')[1]}/preview`, { method: 'POST' })
      .then(() => loadClips())
      .catch((err: unknown) => toast.error(err instanceof Error ? err.message : 'Could not prepare fast playback'))
      .finally(() => setPreparingKey(''))
  }, [clipKey, clipPreview, api, loadClips])
  // A new source starts with the skeleton again.
  useEffect(() => {
    setVideoReady(false)
    setVideoFailed(false)
  }, [videoUrl])

  /** Send a chosen clip. The local file is playable immediately; scanning waits for the saved copy. */
  function startUpload(file: File, name: string) {
    if (!token) {
      toast.error('Your session has expired. Sign in again, then upload.')
      return
    }
    const localUrl = URL.createObjectURL(file)
    const upload = uploadCaseFile({
      file,
      name,
      token,
      onProgress: (percent, saving) => setPending((p) => (p ? { ...p, percent, saving } : p)),
    })
    setPending({ name: name.trim() || file.name, localUrl, percent: 0, saving: false, abort: upload.abort })
    setSelectedKey('')
    setResult(null)
    upload.done
      .then(async ({ key }) => {
        // Storage listings can trail a fresh write, so retry briefly until the new clip shows up.
        // The local file keeps playing meanwhile; it is only dropped once the saved clip is selected.
        let list = await loadClips()
        for (let attempt = 0; attempt < 4 && !list?.some((c) => c.key === key); attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 800))
          list = await loadClips()
        }
        pickClip(key)
        setPending(null)
        URL.revokeObjectURL(localUrl)
        toast.success('Case footage saved. Choose a question, then scan.')
      })
      .catch((err: unknown) => {
        URL.revokeObjectURL(localUrl)
        setPending(null)
        const message = err instanceof Error ? err.message : 'Upload failed'
        if (message !== 'Upload cancelled.') toast.error(message)
      })
  }

  const moment = result?.moments.find((m) => m.rank === selectedRank) ?? result?.moments[0] ?? null

  // A different clip has different moments, so the answer starts over.
  function pickClip(key: string) {
    setSelectedKey(key)
    setResult(null)
    setSelectedRank(null)
    setPlayingFrom(null)
    setVideoTime(0)
    setDuration(0)
  }

  /** Seek and pause, so the frame under the playhead is the one the moment names. */
  function seek(seconds: number) {
    const video = videoRef.current
    if (!video) return
    video.currentTime = seconds
    video.pause()
    setPlayingFrom(seconds)
  }

  function selectMoment(m: Moment) {
    setSelectedRank(m.rank)
    seek(m.startSec)
  }

  async function ask(text: string) {
    if (!clip || text.trim().length < 3 || scanning) return
    setScanning(true)
    setError('')
    setResult(null)
    setSelectedRank(null)
    try {
      const body = await api<ScanResult>('/violations/scan', {
        method: 'POST',
        body: JSON.stringify({
          videoKey: clip.key,
          query: text.trim(),
          category,
          mode,
          ...(frequency === 'auto' ? {} : { intervalSec: Number(frequency) }),
          maxFrames: 120,
        }),
      })
      setResult(body)
      setDraft('')
      if (body.moments.length) {
        setSelectedRank(body.moments[0].rank)
        seek(body.moments[0].startSec)
      } else {
        toast('No candidate moments matched this question.')
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Scan failed'
      setError(message)
      toast.error(message)
    } finally {
      setScanning(false)
    }
  }

  return (
    <div className="flex w-full flex-col gap-6 pb-8">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#8B8F96]">Violation finder</p>
          <h1 className="mt-1 font-serif text-3xl tracking-tight text-[#111827] sm:text-4xl">
            {result ? (
              <>
                Find the moment when <span className="italic text-[#b45309]">{result.query}</span>
              </>
            ) : (
              'Find the moment'
            )}
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-[240px]">
            <FancySelect
              value={selectedKey}
              onValueChange={pickClip}
              placeholder={loadingClips ? 'Loading cases…' : clips.length ? 'Choose a case footage' : 'No footage yet'}
              triggerClassName="h-10 w-full rounded-full border-[#e2e8f0] bg-white px-4 font-medium shadow-none"
              options={clips.map((c) => ({ value: c.key, label: `${c.name}${c.sizeBytes ? ` · ${fmtSize(c.sizeBytes)}` : ''}` }))}
            />
          </div>
          <button
            type="button"
            onClick={() => setUploadOpen(true)}
            className="inline-flex h-10 items-center gap-2 rounded-full bg-[#0f172a] px-4 text-sm font-semibold text-white transition hover:bg-[#1e293b]"
          >
            <Upload className="h-4 w-4" aria-hidden />
            Upload case footage
          </button>
        </div>
      </header>

      {/* Player and playhead */}
      <section className="overflow-hidden rounded-3xl bg-slate-950 shadow-2xl ring-1 ring-slate-900/10">
        <div className="relative mx-auto aspect-video max-h-[60vh] w-full bg-black">
          {videoUrl ? (
            <>
              <video
                ref={videoRef}
                src={videoUrl}
                className={`h-full w-full object-contain transition-opacity duration-300 ${videoReady ? 'opacity-100' : 'opacity-0'}`}
                controls
                playsInline
                preload="auto"
                onLoadedData={() => setVideoReady(true)}
                onError={() => setVideoFailed(true)}
                onTimeUpdate={(e) => setVideoTime(e.currentTarget.currentTime)}
                onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
              />
              {!videoReady && !videoFailed ? <VideoSkeleton /> : null}
              {videoFailed ? (
                <div className="absolute inset-0 flex items-center justify-center text-sm text-slate-300">
                  This footage could not be played. Try again or choose another case.
                </div>
              ) : null}
            </>
          ) : preparing ? (
            <VideoSkeleton label="Preparing fast playback…" />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-slate-400">
              <Film className="h-6 w-6" aria-hidden />
              {loadingClips ? 'Loading footage…' : clips.length ? 'Choose footage to start' : 'Upload case footage to start'}
            </div>
          )}
          {clip ? (
            <span className="absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-full bg-black/60 px-2.5 py-1 text-[11px] font-semibold text-white backdrop-blur">
              <Film className="h-3 w-3" aria-hidden />
              {clip.name}
            </span>
          ) : null}
          {pending ? (
            <div className="absolute left-3 top-3 flex items-center gap-2 rounded-full bg-black/70 py-1 pl-2.5 pr-1 text-[11px] font-semibold text-white backdrop-blur">
              <Film className="h-3 w-3" aria-hidden />
              <span>
                {pending.saving ? 'Saving to storage…' : `Sending · ${pending.percent}%`} · {pending.name}
              </span>
              <button
                type="button"
                onClick={() => pending.abort()}
                className="rounded-full bg-white/15 px-2 py-0.5 hover:bg-white/25"
              >
                Cancel
              </button>
            </div>
          ) : null}
        </div>
        <div className="flex flex-col items-center gap-1 px-5 py-5 text-center">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#b45309]">
            {playingFrom !== null ? `Playing from ${fmtClock(playingFrom)}` : 'Playhead'}
          </p>
          <p className="font-mono text-4xl font-bold tabular-nums text-white sm:text-6xl" aria-live="off">
            {fmtTimer(videoTime)}
          </p>
          <p className="text-xs text-slate-400">
            {duration ? `of ${fmtClock(duration)}` : ''} · Candidate matches are not violations
          </p>
        </div>
      </section>

      {error ? <p className="text-sm text-rose-600">{error}</p> : null}

      {scanning ? (
        <section className="rounded-3xl border border-[#E5E7EB] bg-white p-6 shadow-sm" aria-busy="true" aria-label="Checking footage">
          <div className="animate-pulse space-y-3">
            <div className="h-4 w-80 rounded bg-slate-200" />
            <div className="h-16 w-full rounded bg-slate-100" />
            <div className="h-28 w-full rounded bg-slate-100" />
          </div>
          <p className="mt-4 text-sm text-[#6b7280]">Checking the case footage frame by frame. Long videos take a few minutes.</p>
        </section>
      ) : null}

      {!scanning && result ? (
        <>
          {/* Stats */}
          <section className="flex flex-wrap items-center justify-between gap-3 text-sm text-[#374151]">
            <p>
              <span className="font-semibold text-[#111827]">{result.moments.length}</span> candidate
              {result.moments.length === 1 ? '' : 's'} in {fmtClock(result.durationSec)} of footage
            </p>
            <p className="text-xs text-[#6b7280]">
              {result.framesJudged} frames judged
              {result.framesSkipped ? ` · ${result.framesSkipped} skipped` : ''} · one check every {result.intervalSec} s ·{' '}
              {result.mode === 'see' ? 'something you can see' : 'something that happens'} · {result.category}
            </p>
          </section>

          {/* Timeline */}
          {result.durationSec > 0 && result.timeline.length ? (
            <section className="rounded-3xl border border-[#E5E7EB] bg-white p-5 shadow-sm">
              <div className="relative h-24 w-full" aria-label="Match timeline">
                {result.timeline.map((point) => (
                  <button
                    key={point.tSec}
                    type="button"
                    onClick={() => seek(point.tSec)}
                    title={fmtClock(point.tSec)}
                    aria-label={`Check at ${fmtClock(point.tSec)}`}
                    className={`absolute bottom-0 w-[3px] -translate-x-1/2 rounded-t transition hover:opacity-70 ${
                      point.match ? 'bg-amber-500' : 'bg-slate-300'
                    }`}
                    style={{ left: `${(point.tSec / result.durationSec) * 100}%`, height: `${Math.max(6, point.confidence * 100)}%` }}
                  />
                ))}
                {result.moments.map((m) => (
                  <button
                    key={m.rank}
                    type="button"
                    onClick={() => selectMoment(m)}
                    className={`absolute top-0 -translate-x-1/2 rounded-full px-1.5 text-[11px] font-bold text-white transition ${
                      m.rank === moment?.rank ? 'bg-[#b45309]' : 'bg-[#0f172a]'
                    }`}
                    style={{ left: `${(m.startSec / result.durationSec) * 100}%` }}
                  >
                    {m.rank}
                  </button>
                ))}
              </div>
              <div className="mt-2 flex justify-between font-mono text-[11px] text-[#9CA3AF]">
                <span>00:00:00</span>
                <span>{fmtClock(result.durationSec)}</span>
              </div>
            </section>
          ) : null}

          {/* Film strip of the selected moment */}
          {moment && moment.strip?.length ? (
            <section className="overflow-hidden rounded-3xl bg-[#1f2937] shadow-sm">
              <div className="flex items-center justify-between px-5 pt-4 text-xs text-slate-300">
                <span>
                  Moment #{moment.rank} · {fmtClock(moment.startSec)} – {fmtClock(moment.endSec)}
                </span>
                <span>Click a frame to see it at that time</span>
              </div>
              <div className="flex gap-2 overflow-x-auto px-5 py-4" style={FILM_EDGE}>
                {moment.strip.map((frame) => (
                  <button
                    key={frame.tSec}
                    type="button"
                    onClick={() => seek(frame.tSec)}
                    className="group flex shrink-0 flex-col gap-1 rounded-md bg-amber-700/60 p-1.5 text-left transition hover:bg-amber-600/70"
                  >
                    {frame.thumbnail ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={`data:image/jpeg;base64,${frame.thumbnail}`}
                        alt={`Frame at ${fmtClock(frame.tSec)}`}
                        className="h-24 w-40 rounded object-cover"
                      />
                    ) : (
                      <span className="flex h-24 w-40 items-center justify-center rounded bg-black/40 text-xs text-white/70">no preview</span>
                    )}
                    <span className="flex justify-between font-mono text-[11px] text-white">
                      <span>{fmtClock(frame.tSec)}</span>
                      <span>{Math.round(frame.confidence * 100)}%</span>
                    </span>
                  </button>
                ))}
              </div>
            </section>
          ) : null}

          {/* Moment cards */}
          {result.moments.length ? (
            <section className="flex flex-col gap-3">
              <h2 className="text-sm font-semibold text-[#111827]">Candidate moments</h2>
              <div className="flex gap-3 overflow-x-auto pb-2">
                {result.moments.map((m) => {
                  const pct = Math.round(m.confidence * 100)
                  const active = m.rank === moment?.rank
                  return (
                    <button
                      key={`${m.rank}-${m.startSec}`}
                      type="button"
                      onClick={() => selectMoment(m)}
                      aria-pressed={active}
                      className={`flex w-64 shrink-0 flex-col overflow-hidden rounded-2xl bg-white text-left shadow-sm ring-1 transition hover:-translate-y-0.5 hover:shadow-md ${
                        active ? 'ring-2 ring-[#b45309]' : 'ring-slate-900/10'
                      }`}
                    >
                      <div className="relative aspect-video bg-black">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={`data:image/jpeg;base64,${m.thumbnail}`} alt={`Candidate ${m.rank}`} className="h-full w-full object-cover" />
                        <span className="absolute left-2 top-2 rounded-full bg-[#0f172a] px-2 py-0.5 text-[11px] font-bold text-white">#{m.rank}</span>
                        {m.rank === 1 ? (
                          <span className="absolute right-2 top-2 rounded-full bg-amber-400 px-2 py-0.5 text-[10px] font-bold uppercase text-slate-900">
                            Best match
                          </span>
                        ) : null}
                      </div>
                      <div className="flex flex-col gap-1.5 p-3">
                        <div className="flex items-center justify-between font-mono text-sm font-semibold text-[#111827]">
                          <span>{fmtClock(m.startSec)}</span>
                          <span className="text-xs text-[#6b7280]">lasts {Math.max(1, Math.round(m.endSec - m.startSec))} s</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
                            <div className="h-full rounded-full bg-[#b45309]" style={{ width: `${pct}%` }} />
                          </div>
                          <span className="text-xs font-semibold text-[#111827]">{pct}%</span>
                        </div>
                      </div>
                    </button>
                  )
                })}
              </div>
            </section>
          ) : (
            <p className="rounded-3xl border border-[#E5E7EB] bg-white p-8 text-center text-sm text-[#6b7280]">
              No candidate moments matched this question.
            </p>
          )}

          {/* Selected moment reason */}
          {moment ? (
            <section className="flex flex-col gap-3 rounded-3xl border border-[#E5E7EB] bg-white p-5 shadow-sm sm:flex-row sm:items-start sm:justify-between">
              <div className="flex max-w-3xl flex-col gap-1">
                <p className="text-xs font-semibold uppercase tracking-wide text-[#b45309]">Why this moment matched</p>
                <p className="text-sm leading-6 text-[#374151]">{moment.reason || 'The frames matched the question.'}</p>
                <p className="text-[11px] text-[#9CA3AF]">{result.note}</p>
              </div>
              <button
                type="button"
                onClick={() => seek(moment.startSec)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[#0f172a] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#1e293b]"
              >
                <Play className="h-3 w-3" aria-hidden />
                Play from {fmtClock(moment.startSec)}
              </button>
            </section>
          ) : null}
        </>
      ) : null}

      {/* Composer */}
      <form
        className="flex scroll-mt-24 flex-col gap-2 rounded-3xl border border-[#E5E7EB] bg-white p-3 shadow-lg"
        onSubmit={(e) => {
          e.preventDefault()
          void ask(draft)
        }}
      >
        <textarea
          ref={composerRef}
          rows={2}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              void ask(draft)
            }
          }}
          disabled={!clip || scanning}
          aria-label="What to look for"
          placeholder={
            clip
              ? 'Describe what to find, e.g. "a person climbing the gate"'
              : pending
                ? 'Footage is still saving. You can ask as soon as it is stored.'
                : 'Upload case footage first'
          }
          className="w-full resize-none rounded-2xl bg-transparent px-3 py-2 text-base text-[#111827] outline-none placeholder:text-[#9CA3AF] disabled:opacity-50"
        />
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <div className="flex flex-wrap items-center gap-2">
            <div role="radiogroup" aria-label="Kind of match" className="inline-flex gap-1 rounded-full bg-[#F3F4F6] p-1">
              {(
                [
                  { value: 'see', label: 'Something you can see' },
                  { value: 'happens', label: 'Something that happens' },
                ] as const
              ).map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={mode === option.value}
                  onClick={() => setMode(option.value)}
                  className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                    mode === option.value ? 'bg-white text-[#111827] shadow-sm' : 'text-[#6b7280] hover:text-[#111827]'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <div className="w-[200px]">
              <FancySelect
                value={category}
                onValueChange={setCategory}
                placeholder="Case type"
                triggerClassName="h-8 w-full rounded-full border-[#e2e8f0] bg-white px-3 text-xs shadow-none"
                options={categories.map((c) => ({ value: c.id, label: c.label }))}
              />
            </div>
            <div className="w-[220px]">
              <FancySelect
                value={frequency}
                onValueChange={setFrequency}
                placeholder="Check frequency"
                triggerClassName="h-8 w-full rounded-full border-[#e2e8f0] bg-white px-3 text-xs shadow-none"
                options={FREQUENCIES}
              />
            </div>
          </div>
          <button
            type="submit"
            disabled={!clip || draft.trim().length < 3 || scanning}
            className="inline-flex h-10 items-center gap-2 rounded-full bg-[#0f172a] px-5 text-sm font-semibold text-white transition hover:bg-[#1e293b] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Send className="h-4 w-4" aria-hidden />
            {scanning ? 'Scanning…' : 'Scan footage'}
          </button>
        </div>
      </form>

      <CaseUploadDialog open={uploadOpen} onOpenChange={setUploadOpen} onStart={startUpload} />
    </div>
  )
}
