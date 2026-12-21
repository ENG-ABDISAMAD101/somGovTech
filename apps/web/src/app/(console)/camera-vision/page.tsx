'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { hasPermission } from '@somgov/shared'
import { Button } from '@somgov/ui'
import { CreateVisionSceneModal, type VisionCameraOption } from '@/components/create-vision-scene-modal'
import { useApi, useAuth } from '@/lib/auth'

type Scene = {
  id: string
  name: string
  cameraId: string
  cameraName?: string
  status: string
  hasEvents?: boolean
  eventCount?: number | null
  createdAt: string
  error?: string | null
}

function statusTone(status: string) {
  if (status === 'READY') return 'bg-emerald-500/15 text-emerald-700'
  if (status === 'FAILED') return 'bg-rose-500/15 text-rose-700'
  if (status === 'UPLOADING') return 'bg-sky-500/15 text-sky-800'
  return 'bg-zinc-500/15 text-zinc-700'
}

function statusLabel(status: string) {
  if (status === 'READY') return 'Ready'
  if (status === 'UPLOADING') return 'Uploading'
  if (status === 'FAILED') return 'Failed'
  return status
}

export default function CameraVisionPage() {
  const router = useRouter()
  const { api } = useApi()
  const { user } = useAuth()
  const canManage = user ? hasPermission(user.role, 'camera:manage') : false
  const [scenes, setScenes] = useState<Scene[]>([])
  const [cameras, setCameras] = useState<VisionCameraOption[]>([])
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)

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
    }
  }, [api])

  useEffect(() => {
    load()
  }, [load])

  const counts = useMemo(
    () => ({
      total: scenes.length,
      ready: scenes.filter((s) => s.status === 'READY').length,
      uploading: scenes.filter((s) => s.status === 'UPLOADING').length,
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
            Prepared CCTV recordings with their timestamp events. Videos are stored unchanged and play on Traffic.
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
          ['Ready', counts.ready],
          ['Uploading', counts.uploading],
        ].map(([label, value]) => (
          <div key={String(label)} className="rounded-2xl border border-[#e2e8f0] bg-white px-4 py-3">
            <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#94a3b8]">{label}</div>
            <div className="mt-1 font-serif text-2xl text-[#0f172a]">{value}</div>
          </div>
        ))}
      </div>

      {error ? <p className="text-sm text-rose-600">{error}</p> : null}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {scenes.length === 0 ? (
          <div className="col-span-full rounded-2xl border border-dashed border-[#cbd5e1] bg-white px-6 py-16 text-center text-sm text-[#64748b]">
            No scenes yet. Upload a prepared recording to make it available on Traffic.
          </div>
        ) : (
          scenes.map((scene) => (
            <article
              key={scene.id}
              className="flex flex-col overflow-hidden rounded-2xl border border-[#e2e8f0] bg-white shadow-sm"
            >
              <div className="flex aspect-video items-center justify-center bg-[#0b1220] text-xs text-white/50">
                {scene.cameraName || scene.cameraId}
              </div>
              <div className="flex flex-1 flex-col gap-2 p-4">
                <div className="flex items-start justify-between gap-2">
                  <h2 className="font-semibold text-[#0f172a]">{scene.name}</h2>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${statusTone(scene.status)}`}
                  >
                    {statusLabel(scene.status)}
                  </span>
                </div>
                <p className="text-xs text-[#64748b]">
                  {scene.cameraName || scene.cameraId} · {new Date(scene.createdAt).toLocaleString()}
                </p>
                <p className="text-xs text-[#475569]">
                  {scene.hasEvents ? `${scene.eventCount ?? 0} timestamp events` : 'No events file'}
                </p>
                {scene.error ? <p className="text-xs text-rose-600">{scene.error}</p> : null}
                <div className="mt-auto flex flex-wrap gap-2 pt-2">
                  <Link href={`/camera-vision/${scene.id}`}>
                    <Button size="sm" variant="ghost" className="border border-[#e2e8f0]">
                      Open
                    </Button>
                  </Link>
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
          load()
        }}
        onViewScene={() => {
          setOpen(false)
          load()
          router.push('/traffic')
        }}
      />
    </div>
  )
}
