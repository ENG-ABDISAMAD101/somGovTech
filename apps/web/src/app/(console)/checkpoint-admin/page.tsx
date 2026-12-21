'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Camera, Check, Lock, Share2, ShieldCheck, Users } from 'lucide-react'
import { toast } from 'sonner'
import { useApi } from '@/lib/auth'

type Checkpoint = {
  id: string
  name: string
  district?: string
  cameraIds: string[]
  allowCameraSharing: boolean
}

type Camera = { id: string; name?: string; checkpointId?: string | null; district?: string }
type StaffUser = { id: string; name: string; email: string; role: string; checkpointIds?: string[]; disabled?: boolean }

export default function CheckpointAdminPage() {
  const { api } = useApi()
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([])
  const [cameras, setCameras] = useState<Camera[]>([])
  const [users, setUsers] = useState<StaffUser[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draftCameras, setDraftCameras] = useState<string[]>([])
  const [draftSharing, setDraftSharing] = useState(false)
  const [draftUsers, setDraftUsers] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const [cp, cam, us] = await Promise.all([
        api<{ checkpoints: Checkpoint[] }>('/checkpoints'),
        api<{ cameras: Camera[] }>('/cameras'),
        api<{ users: StaffUser[] }>('/users'),
      ])
      setCheckpoints(cp.checkpoints)
      setCameras(cam.cameras)
      setUsers(us.users.filter((u) => u.role === 'CHECKPOINT_USER' && !u.disabled))
      setSelectedId((current) => current ?? cp.checkpoints[0]?.id ?? null)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load checkpoints')
    }
  }, [api])

  useEffect(() => {
    void load()
  }, [load])

  const selected = useMemo(() => checkpoints.find((c) => c.id === selectedId) ?? null, [checkpoints, selectedId])

  useEffect(() => {
    if (!selected) return
    setDraftCameras(selected.cameraIds)
    setDraftSharing(selected.allowCameraSharing)
    setDraftUsers(users.filter((u) => (u.checkpointIds ?? []).includes(selected.id)).map((u) => u.id))
  }, [selected, users])

  function toggle(list: string[], id: string) {
    return list.includes(id) ? list.filter((x) => x !== id) : [...list, id]
  }

  async function save() {
    if (!selected) return
    setSaving(true)
    try {
      await api(`/checkpoints/${selected.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ cameraIds: draftCameras, allowCameraSharing: draftSharing }),
      })
      await api(`/checkpoints/${selected.id}/users`, {
        method: 'PATCH',
        body: JSON.stringify({ userIds: draftUsers }),
      })
      toast.success('Checkpoint assignments saved')
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  const cameraOwner = (cameraId: string) => checkpoints.find((c) => c.id !== selectedId && c.cameraIds.includes(cameraId))

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <header>
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-emerald-700">Administration</p>
        <h1 className="mt-1 flex items-center gap-3 text-3xl font-semibold text-slate-900">
          <ShieldCheck className="h-8 w-8 text-emerald-600" aria-hidden />
          Checkpoint assignments
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-slate-500">
          Choose a checkpoint, the camera it monitors and the officers who work there. Checkpoint users only see their own
          checkpoint's camera and events. Camera sharing needs to be enabled on both checkpoints.
        </p>
      </header>

      {error && <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">{error}</div>}

      <div className="grid gap-6 lg:grid-cols-[280px_1fr]">
        <aside className="space-y-2 rounded-3xl bg-white p-3 shadow-sm ring-1 ring-slate-200">
          {checkpoints.map((cp) => {
            const active = cp.id === selectedId
            return (
              <button
                key={cp.id}
                type="button"
                onClick={() => setSelectedId(cp.id)}
                className={`flex w-full items-center justify-between rounded-2xl px-4 py-3 text-left transition ${
                  active ? 'bg-slate-900 text-white shadow-md' : 'hover:bg-slate-50 text-slate-700'
                }`}
              >
                <span>
                  <span className="block text-sm font-semibold">{cp.name}</span>
                  <span className={`block text-xs ${active ? 'text-slate-300' : 'text-slate-500'}`}>
                    {cp.cameraIds.length} camera{cp.cameraIds.length === 1 ? '' : 's'}
                  </span>
                </span>
                {cp.allowCameraSharing && <Share2 className="h-4 w-4 opacity-70" aria-label="Sharing enabled" />}
              </button>
            )
          })}
        </aside>

        {selected ? (
          <section className="space-y-6 rounded-3xl bg-white p-6 shadow-sm ring-1 ring-slate-200">
            <div>
              <h2 className="text-xl font-semibold text-slate-900">{selected.name}</h2>
              <p className="text-sm text-slate-500">{selected.district ?? 'No district'}</p>
            </div>

            <div>
              <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Camera className="h-4 w-4 text-sky-600" aria-hidden /> Assigned cameras
              </h3>
              <div className="grid gap-3 sm:grid-cols-2">
                {cameras.map((cam) => {
                  const on = draftCameras.includes(cam.id)
                  const owner = cameraOwner(cam.id)
                  const blocked = !on && owner && !(draftSharing && owner.allowCameraSharing)
                  return (
                    <button
                      key={cam.id}
                      type="button"
                      disabled={Boolean(blocked)}
                      onClick={() => setDraftCameras((list) => toggle(list, cam.id))}
                      className={`flex items-center justify-between rounded-2xl border px-4 py-3 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${
                        on ? 'border-emerald-400 bg-emerald-50' : 'border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <span>
                        <span className="block text-sm font-medium text-slate-900">{cam.name || cam.id}</span>
                        <span className="block text-xs text-slate-500">
                          {blocked && owner ? `On ${owner.name}` : cam.id}
                        </span>
                      </span>
                      {on ? <Check className="h-5 w-5 text-emerald-600" aria-hidden /> : blocked ? <Lock className="h-4 w-4 text-slate-400" aria-hidden /> : null}
                    </button>
                  )
                })}
              </div>
            </div>

            <label className="flex items-center justify-between rounded-2xl bg-slate-50 p-4">
              <span>
                <span className="block text-sm font-medium text-slate-900">Allow camera sharing</span>
                <span className="block text-xs text-slate-500">
                  Lets this checkpoint share a camera with another checkpoint that also allows sharing.
                </span>
              </span>
              <input
                type="checkbox"
                className="h-5 w-5 accent-emerald-600"
                checked={draftSharing}
                onChange={(e) => setDraftSharing(e.target.checked)}
              />
            </label>

            <div>
              <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Users className="h-4 w-4 text-violet-600" aria-hidden /> Checkpoint users
              </h3>
              {users.length === 0 ? (
                <p className="text-sm text-slate-500">No checkpoint users yet. Create one in Users with the checkpoint role.</p>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  {users.map((u) => {
                    const on = draftUsers.includes(u.id)
                    return (
                      <button
                        key={u.id}
                        type="button"
                        onClick={() => setDraftUsers((list) => toggle(list, u.id))}
                        className={`flex items-center justify-between rounded-2xl border px-4 py-3 text-left transition ${
                          on ? 'border-violet-400 bg-violet-50' : 'border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <span>
                          <span className="block text-sm font-medium text-slate-900">{u.name}</span>
                          <span className="block text-xs text-slate-500">{u.email}</span>
                        </span>
                        {on && <Check className="h-5 w-5 text-violet-600" aria-hidden />}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                disabled={saving}
                onClick={() => void save()}
                className="rounded-xl bg-slate-900 px-6 py-3 text-sm font-semibold text-white shadow-md transition hover:bg-slate-800 disabled:opacity-50"
              >
                {saving ? 'Saving…' : 'Save assignments'}
              </button>
            </div>
          </section>
        ) : (
          <div className="rounded-3xl bg-white p-10 text-center text-sm text-slate-500 shadow-sm ring-1 ring-slate-200">
            No checkpoints yet.
          </div>
        )}
      </div>
    </div>
  )
}
