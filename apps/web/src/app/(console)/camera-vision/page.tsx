'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { hasPermission } from '@somgov/shared'
import { Button } from '@somgov/ui'
import { CreateVisionSceneModal, type VisionCameraOption } from '@/components/create-vision-scene-modal'
import { useApi, useAuth } from '@/lib/auth'
import { SceneCardSkeleton } from '@/components/skeletons'

type Scene = {
  id: string
  name: string
  cameraId: string
  cameraName?: string
  status: string
  hasEvents?: boolean
  eventCount?: number | null
  createdAt: string
  location?: string | null
  progress?: number
  progressMessage?: string | null
  detection?: { total: number; inspect: number; byClass: Record<string, number> } | null
  error?: string | null
}

const BUSY = ['QUEUED', 'ANALYZING']

function statusTone(status: string, processed: boolean) {
  if (status === 'READY' && processed) return 'bg-emerald-500/15 text-emerald-700'
  if (status === 'FAILED') return 'bg-rose-500/15 text-rose-700'
  if (status === 'UPLOADING' || BUSY.includes(status)) return 'bg-sky-500/15 text-sky-800'
  return 'bg-zinc-500/15 text-zinc-700'
}

function statusLabel(status: string, processed: boolean) {
  if (status === 'READY') return processed ? 'Completed' : 'Uploaded'
  if (status === 'QUEUED') return 'Queued'
  if (status === 'ANALYZING') return 'Processing'
  if (status === 'UPLOADING') return 'Uploading'
  if (status === 'FAILED') return 'Failed'
  return status
}

export default function CameraVisionPage() {
  const { api } = useApi()
  const { user } = useAuth()
  const canManage = user ? hasPermission(user.role, 'camera:manage') : false
  const [scenes, setScenes] = useState<Scene[]>([])
  const [cameras, setCameras] = useState<VisionCameraOption[]>([])
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(true)
  // A video that has just been uploaded and is not in the list yet
  const [arriving, setArriving] = useState(false)

  const load = useCallback(async () => {
    try {
      const [list, cams] = await Promise.all([
        api<{ scenes: Scene[] }>('/vision/scenes'),
        api<{ cameras: Array<{ id: string; name: string; code?: string; district?: string }> }>('/cameras'),
      ])
      setScenes(list.scenes)
      setCameras(
        (cams.cameras || []).map((c) => ({
          id: c.id,
          name: c.name,
          code: c.code,
          district: c.district,
        })),
      )
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load')
    } finally {
      setLoading(false)
    }
  }, [api])

  useEffect(() => {
    load()
  }, [load])

  const busy = scenes.some((s) => BUSY.includes(s.status))
  useEffect(() => {
    if (!busy) return
    const timer = setInterval(load, 3000)
    return () => clearInterval(timer)
  }, [busy, load])

  async function process(id: string) {
    let failure = ''
    try {
      await api(`/vision/scenes/${id}/analyze`, { method: 'POST', body: '{}' })
    } catch (err) {
      failure = err instanceof Error ? err.message : 'Could not start processing'
    }
    await load()
    if (failure) setError(failure)
  }

  const counts = useMemo(
    () => ({
      total: scenes.length,
      processed: scenes.filter((s) => s.status === 'READY' && s.detection).length,
      busy: scenes.filter((s) => BUSY.includes(s.status)).length,
    }),
    [scenes],
  )

  async function remove(id: string) {
    if (!confirm('Delete this scene and its stored video?')) return
    let failure = ''
    try {
      await api(`/vision/scenes/${id}`, { method: 'DELETE' })
    } catch (err) {
      // Usually the scene was already deleted and this list is stale.
      failure = err instanceof Error ? err.message : 'Delete failed'
    }
    await load()
    if (failure) setError(`${failure}. The list has been refreshed.`)
  }

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-serif text-4xl text-[#0f172a]">Camera Vision</h1>
          <p className="mt-1 max-w-2xl text-sm text-[#64748b]">
            Upload a traffic recording. Vehicles are detected and tracked once, then the results appear on Traffic.
          </p>
        </div>
        {canManage ? (
          <Button onClick={() => setOpen(true)}>+ Upload scene</Button>
        ) : (
          <span className="text-xs text-[#94a3b8]">View only — ask an admin to upload scenes</span>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        {[
          ['Scenes', counts.total],
          ['Processed', counts.processed],
          ['In progress', counts.busy],
        ].map(([label, value]) => (
          <div key={String(label)} className="rounded-2xl border border-[#e2e8f0] bg-white px-4 py-3">
            <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#94a3b8]">{label}</div>
            {loading ? (
              <div className="skeleton mt-2 h-6 w-10" />
            ) : (
              <div className="mt-1 font-serif text-2xl text-[#0f172a]">{value}</div>
            )}
          </div>
        ))}
      </div>

      {error ? <p className="text-sm text-rose-600">{error}</p> : null}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {arriving ? <SceneCardSkeleton label="Adding your video…" /> : null}
        {loading ? (
          [0, 1, 2].map((i) => <SceneCardSkeleton key={i} />)
        ) : scenes.length === 0 && !arriving ? (
          <div className="col-span-full rounded-2xl border border-dashed border-[#cbd5e1] bg-white px-6 py-16 text-center text-sm text-[#64748b]">
            No scenes yet. Upload a traffic recording to start.
          </div>
        ) : (
          scenes.map((scene) => (
            <article
              key={scene.id}
              className="flex flex-col overflow-hidden rounded-2xl border border-[#e2e8f0] bg-white shadow-sm"
            >
              <div className="flex aspect-video items-center justify-center bg-[#141414] text-xs text-white/50">
                {scene.cameraName || scene.cameraId}
              </div>
              <div className="flex flex-1 flex-col gap-2 p-4">
                <div className="flex items-start justify-between gap-2">
                  <h2 className="font-semibold text-[#0f172a]">{scene.name}</h2>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${statusTone(scene.status, Boolean(scene.detection))}`}
                  >
                    {statusLabel(scene.status, Boolean(scene.detection))}
                  </span>
                </div>
                <p className="text-xs text-[#64748b]">
                  {scene.cameraName || scene.cameraId} · {new Date(scene.createdAt).toLocaleString()}
                </p>
                {scene.location ? <p className="text-xs text-[#64748b]">{scene.location}</p> : null}
                {BUSY.includes(scene.status) ? (
                  <div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-[#e2e8f0]">
                      <div className="h-full rounded-full bg-[#0f172a] transition-[width]" style={{ width: `${scene.progress ?? 0}%` }} />
                    </div>
                    <p className="mt-1 text-xs text-[#475569]">
                      {scene.progress ?? 0}% · {scene.progressMessage || 'Waiting for the vision worker'}
                    </p>
                  </div>
                ) : scene.detection ? (
                  <p className="text-xs text-[#475569]">
                    {scene.detection.total} tracked vehicles · {scene.detection.inspect} uncertain
                  </p>
                ) : null}
                {scene.error ? <p className="text-xs text-rose-600">{scene.error}</p> : null}
                <div className="mt-auto flex flex-wrap gap-2 pt-2">
                  <Link href={`/camera-vision/${scene.id}`}>
                    <Button size="sm" variant="ghost" className="border border-[#e2e8f0] text-[#0f172a]">
                      {scene.detection ? 'Review results' : 'Open'}
                    </Button>
                  </Link>
                  {canManage && (scene.status === 'FAILED' || (scene.status === 'READY' && !scene.detection)) ? (
                    <Button size="sm" onClick={() => process(scene.id)}>
                      {scene.status === 'FAILED' ? 'Retry' : 'Detect vehicles'}
                    </Button>
                  ) : null}
                  {canManage ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="border border-rose-200 text-rose-700"
                      onClick={() => remove(scene.id)}
                    >
                      Delete
                    </Button>
                  ) : null}
                </div>
              </div>
            </article>
          ))
        )}
      </div>

      <CreateVisionSceneModal
        open={open}
        onOpenChange={setOpen}
        cameras={cameras}
        onUploaded={() => {
          setArriving(true)
          void load().finally(() => setArriving(false))
        }}
        onViewScene={() => {
          setOpen(false)
          load()
        }}
      />
    </div>
  )
}
