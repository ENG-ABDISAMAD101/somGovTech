'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Camera, Radio, ShieldCheck } from 'lucide-react'
import { NOT_A_VIOLATION, advancePlayback, newPlaybackState, type PlaybackState, type TrafficEvent } from '@somgov/shared'
import { useApi } from '@/lib/auth'

type Checkpoint = { id: string; name: string; district?: string }
type Camera = { id: string; name?: string }
type Alert = TrafficEvent & { shownAt: number }

export default function CheckpointMonitorPage() {
  const { api } = useApi()
  const [checkpoint, setCheckpoint] = useState<Checkpoint | null>(null)
  const [camera, setCamera] = useState<Camera | null>(null)
  const [events, setEvents] = useState<TrafficEvent[]>([])
  const [alerts, setAlerts] = useState<Alert[]>([])
  const [now, setNow] = useState(0)
  const [status, setStatus] = useState<'loading' | 'ready' | 'none' | 'error'>('loading')
  const [message, setMessage] = useState<string | null>(null)
  const playback = useRef<PlaybackState>(newPlaybackState())
  const videoRef = useRef<HTMLVideoElement>(null)

  // Load the checkpoint this user is assigned to and its camera. No camera selection by the user.
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const list = await api<{ checkpoints: Checkpoint[] }>('/checkpoints')
        const cp = list.checkpoints[0] ?? null
        if (!cp) {
          if (!cancelled) setStatus('none')
          return
        }
        const ws = await api<{ checkpoint: Checkpoint; cameras: Camera[] }>(`/checkpoints/${cp.id}/workspace`)
        const cam = ws.cameras[0] ?? null
        if (cancelled) return
        setCheckpoint(cp)
        setCamera(cam)
        if (!cam) setStatus('none')
      } catch (err) {
        if (!cancelled) {
          setMessage(err instanceof Error ? err.message : 'Could not load your checkpoint')
          setStatus('error')
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [api])

  // Load the camera's event timeline.
  useEffect(() => {
    if (!camera) return
    let cancelled = false
    api<{ events: TrafficEvent[] }>(`/cameras/${camera.id}/traffic-events`)
      .then((body) => {
        if (cancelled) return
        setEvents(body.events)
        playback.current = newPlaybackState()
        setAlerts([])
        setStatus('ready')
      })
      .catch((err) => {
        if (cancelled) return
        setMessage(err instanceof Error ? err.message : 'Could not load events')
        setStatus('error')
      })
    return () => {
      cancelled = true
    }
  }, [api, camera])

  // Only advance playback while the video is actually playing (paused video fires nothing).
  const onTimeUpdate = useCallback(() => {
    const video = videoRef.current
    if (!video || video.paused) return
    const step = advancePlayback(events, playback.current, video.currentTime)
    playback.current = step.state
    setNow(video.currentTime)
    if (step.fire.length) {
      const stamped = step.fire.map((event) => ({ ...event, shownAt: Date.now() }))
      setAlerts((list) => [...stamped.reverse(), ...list].slice(0, 40))
    }
  }, [events])

  // Keep the video progress readout correct after a seek while paused.
  const onSeeked = useCallback(() => {
    const video = videoRef.current
    if (video) setNow(video.currentTime)
  }, [])

  const src = camera ? `/cctv/${encodeURIComponent(camera.id)}.mp4` : null

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-emerald-700">Checkpoint monitoring</p>
          <h1 className="mt-1 flex items-center gap-3 text-3xl font-semibold text-slate-900">
            <ShieldCheck className="h-8 w-8 text-emerald-600" aria-hidden />
            {checkpoint?.name ?? 'Your checkpoint'}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {camera ? `Camera: ${camera.name || camera.id}` : 'No camera is assigned to your checkpoint yet.'}
          </p>
        </div>
        <span className="inline-flex items-center gap-2 rounded-full bg-sky-50 px-3 py-1.5 text-sm font-medium text-sky-700 ring-1 ring-sky-200">
          <Radio className="h-4 w-4" aria-hidden /> Demo playback · not live detection
        </span>
      </header>

      {status === 'error' && (
        <div className="flex items-start gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {message}
        </div>
      )}

      {status === 'none' && (
        <div className="rounded-3xl bg-white p-12 text-center shadow-sm ring-1 ring-slate-200">
          <Camera className="mx-auto h-10 w-10 text-slate-400" aria-hidden />
          <p className="mt-4 text-sm text-slate-600">No checkpoint or camera is assigned to your account. Ask an administrator.</p>
        </div>
      )}

      {camera && src && (
        <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
          <section className="overflow-hidden rounded-3xl bg-slate-950 shadow-xl ring-1 ring-slate-900/10">
            <video
              ref={videoRef}
              src={src}
              className="aspect-video w-full bg-black"
              autoPlay
              loop
              muted
              playsInline
              controls
              onTimeUpdate={onTimeUpdate}
              onSeeked={onSeeked}
              onError={() => {
                setMessage(`No demo video found for ${camera.id}.`)
                setStatus('error')
              }}
            />
            <div className="flex items-center justify-between px-5 py-3 text-xs text-slate-400">
              <span>{events.length} scheduled events</span>
              <span className="font-mono">{now.toFixed(1)} s</span>
            </div>
          </section>

          <section className="flex max-h-[520px] flex-col rounded-3xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-semibold text-slate-900">Alerts</h2>
              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">{alerts.length}</span>
            </div>
            <div className="flex-1 space-y-3 overflow-y-auto pr-1">
              {alerts.length === 0 && (
                <p className="rounded-2xl bg-slate-50 p-4 text-sm text-slate-500">
                  Alerts appear here when the video reaches a scheduled event.
                </p>
              )}
              {alerts.map((alert) => (
                <article
                  key={`${alert.id}-${alert.shownAt}`}
                  className="rounded-2xl border border-amber-200 bg-gradient-to-br from-amber-50 to-white p-4 shadow-sm"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-sm font-semibold text-slate-900">{alert.plateNumber ?? 'Unreadable plate'}</span>
                    <span className="font-mono text-xs text-slate-500">{alert.timestamp.toFixed(1)} s</span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">
                    Tax: {alert.taxStatus ?? 'not checked'}
                    {alert.confidence !== null ? ` · confidence ${(alert.confidence * 100).toFixed(0)}%` : ''}
                  </p>
                  <p className="mt-2 text-[11px] text-slate-500">{NOT_A_VIOLATION}</p>
                </article>
              ))}
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
