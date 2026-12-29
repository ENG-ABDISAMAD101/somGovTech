'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import {
  Ban,
  Cctv,
  CheckCircle2,
  Loader2,
  MapPin,
  Pencil,
  Plus,
  Search,
  Signal,
  UserCheck,
  Video,
  WifiOff,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { DISTRICTS } from '@somgov/shared'
import { FancySelect, Modal } from '@somgov/ui'
import { AddressAutocomplete } from '@/components/address-autocomplete'
import { useApi } from '@/lib/auth'
import { useI18n } from '@/lib/i18n'
import type { MogadishuPlace } from '@/lib/mogadishu-places'
import { PageSkeleton, type SkeletonColumn } from '@/components/skeletons'

type CameraRow = {
  id: string
  name: string
  code: string
  address?: string
  district?: string
  type?: string
  feedType?: string
  connectionStatus?: string
  liveFeedStatus?: string
  lastSuccessfulConnection?: string | null
  disabled?: boolean
  location?: { type: 'Point'; coordinates: [number, number] }
}

const CREATE_STEPS = 3

const CAMERA_TYPES = [
  { value: 'fixed', label: 'Fixed', detail: 'Stationary roadside / junction cam' },
  { value: 'ptz', label: 'PTZ', detail: 'Pan-tilt-zoom coverage' },
  { value: 'checkpoint', label: 'Checkpoint', detail: 'Desk / gate camera' },
] as const

const DISTRICT_FILTERS = [
  { value: 'all', label: 'All districts' },
  ...DISTRICTS.map((value) => ({ value, label: value })),
]

const STATUS_FILTERS = [
  { value: 'all', label: 'All status' },
  { value: 'online', label: 'Configured online' },
  { value: 'offline', label: 'Configured offline' },
  { value: 'degraded', label: 'Degraded' },
]

const TYPE_FILTERS = [
  { value: 'all', label: 'All types' },
  ...CAMERA_TYPES.map((item) => ({ value: item.value, label: item.label })),
]

function truncateText(text: string, max = 32) {
  const t = text.trim()
  if (t.length <= max) return t
  return `${t.slice(0, max - 1).trimEnd()}…`
}

function StatCard({
  label,
  value,
  icon: Icon,
  tone,
}: {
  label: string
  value: number
  icon: typeof Cctv
  tone: 'white' | 'green' | 'amber' | 'blue' | 'rose'
}) {
  const tones = {
    white: 'bg-white border-[#e2e8f0] text-[#0f172a]',
    green: 'bg-white border-[#e5e5e5] text-[#15803d]',
    amber: 'bg-white border-[#e5e5e5] text-[#b45309]',
    blue: 'bg-white border-[#e5e5e5] text-[#0a0a0a]',
    rose: 'bg-white border-[#e5e5e5] text-[#e11d48]',
  }
  return (
    <article className={`rounded-2xl border p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] ${tones[tone]}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[13px] font-medium text-[#64748b]">{label}</p>
          <p className="mt-3 text-[32px] font-semibold leading-none tracking-tight text-[#0f172a]">{value}</p>
        </div>
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-current shadow-sm ring-1 ring-black/5">
          <Icon className="h-[18px] w-[18px]" strokeWidth={2} />
        </span>
      </div>
    </article>
  )
}

function StatusPill({ status, disabled }: { status?: string; disabled?: boolean }) {
  if (disabled) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#b45309]">
        <span className="h-1.5 w-1.5 rounded-full bg-[#f59e0b]" />
        Disabled
      </span>
    )
  }
  const value = status || 'offline'
  if (value === 'online') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#15803d]">
        <span className="h-1.5 w-1.5 rounded-full bg-[#22c55e]" />
        Configured online
      </span>
    )
  }
  if (value === 'degraded') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#b45309]">
        <span className="h-1.5 w-1.5 rounded-full bg-[#f59e0b]" />
        Degraded
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#e11d48]">
      <span className="h-1.5 w-1.5 rounded-full bg-[#e11d48]" />
      Offline
    </span>
  )
}

const SKELETON_COLUMNS: SkeletonColumn[] = [
  { label: 'Camera', kind: 'media' },
  { label: 'District', kind: 'text' },
  { label: 'Address', kind: 'stack' },
  { label: 'Type', kind: 'pill' },
  { label: 'Status', kind: 'status' },
  { label: 'Actions', kind: 'actions', actions: 3 },
]

function SkeletonCameras() {
  const { t } = useI18n()
  return (
    <PageSkeleton
      title={t('nav.cameras')}
      description="Demo configuration. Enabling or disabling a camera here is an administrative setting, not a verified live CCTV connection. Changes are saved and audited."
      compact
      action
      stats={3}
      filters={3}
      columns={SKELETON_COLUMNS}
    />
  )
}

const emptyForm = {
  name: '',
  type: 'fixed' as string,
  district: (DISTRICTS[0] ?? 'Hodan') as string,
  addressQuery: '',
  placeId: '',
  address: '',
  lng: null as number | null,
  lat: null as number | null,
}

export default function CamerasPage() {
  const { api } = useApi()
  const { t } = useI18n()
  const [loading, setLoading] = useState(true)
  const [pending, setPending] = useState(false)
  const [cameras, setCameras] = useState<CameraRow[]>([])
  const [query, setQuery] = useState('')
  const [districtFilter, setDistrictFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [typeFilter, setTypeFilter] = useState('all')
  const [createOpen, setCreateOpen] = useState(false)
  const [createStep, setCreateStep] = useState(1)
  const [editOpen, setEditOpen] = useState(false)
  const [editStep, setEditStep] = useState(1)
  const [editing, setEditing] = useState<CameraRow | null>(null)
  const [form, setForm] = useState(emptyForm)

  async function load() {
    setLoading(true)
    try {
      const body = await api<{ cameras: CameraRow[] }>('/cameras')
      setCameras(body.cameras ?? [])
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load cameras')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [api])

  const stats = useMemo(() => {
    const active = cameras.filter((c) => !c.disabled)
    const online = active.filter((c) => c.connectionStatus === 'online').length
    const offline = active.filter((c) => c.connectionStatus === 'offline' || !c.connectionStatus).length
    return { total: cameras.length, online, offline, active: active.length, inactive: cameras.length - active.length }
  }, [cameras])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return cameras.filter((camera) => {
      if (districtFilter !== 'all' && camera.district !== districtFilter) return false
      if (statusFilter === 'online' || statusFilter === 'offline' || statusFilter === 'degraded') {
        if (camera.disabled || (camera.connectionStatus || 'offline') !== statusFilter) return false
      }
      if (typeFilter !== 'all' && (camera.type || 'fixed') !== typeFilter) return false
      if (!q) return true
      return (
        camera.name.toLowerCase().includes(q) ||
        (camera.code || '').toLowerCase().includes(q) ||
        (camera.address || '').toLowerCase().includes(q) ||
        (camera.district || '').toLowerCase().includes(q)
      )
    })
  }, [cameras, query, districtFilter, statusFilter, typeFilter])

  function openCreate() {
    setEditing(null)
    setForm(emptyForm)
    setCreateStep(1)
    setCreateOpen(true)
  }

  function openEdit(camera: CameraRow) {
    const coords = camera.location?.coordinates
    setEditing(camera)
    setForm({
      name: camera.name,
      type: camera.type || 'fixed',
      district: camera.district || DISTRICTS[0] || 'Hodan',
      addressQuery: camera.name,
      placeId: camera.id,
      address: camera.address || '',
      lng: coords?.[0] ?? null,
      lat: coords?.[1] ?? null,
    })
    setEditStep(1)
    setEditOpen(true)
  }

  async function toggleDisabled(camera: CameraRow) {
    setPending(true)
    try {
      const next = !camera.disabled
      await api(`/cameras/${camera.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ disabled: next }),
      })
      toast.success(next ? 'Camera disabled' : 'Camera enabled')
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Update failed')
    } finally {
      setPending(false)
    }
  }

  function applyPlace(place: MogadishuPlace) {
    setForm((prev) => ({
      ...prev,
      addressQuery: place.label,
      placeId: place.id,
      address: place.address,
      district: place.district,
      lng: place.coordinates[0],
      lat: place.coordinates[1],
    }))
  }

  function createBack() {
    if (createStep <= 1) {
      setCreateOpen(false)
      return
    }
    setCreateStep((step) => step - 1)
  }

  function createContinue() {
    if (createStep === 1) {
      if (!form.type) {
        toast.error('Choose a camera type')
        return
      }
      setCreateStep(2)
      return
    }
    if (createStep === 2) {
      if (form.name.trim().length < 2) {
        toast.error('Enter a camera name')
        return
      }
      setCreateStep(3)
    }
  }

  async function confirmCreate() {
    if (!form.placeId || !form.address || form.lng == null || form.lat == null) {
      toast.error('Search the map and pick an exact location')
      setCreateStep(3)
      return
    }
    setPending(true)
    try {
      const name = form.name.trim().slice(0, 80)
      const address = form.address.trim().slice(0, 160)
      await api('/cameras', {
        method: 'POST',
        body: JSON.stringify({
          name,
          address,
          district: form.district,
          type: form.type,
          feedType: 'simulated',
          source: 'simulated',
          location: {
            type: 'Point',
            coordinates: [form.lng, form.lat],
          },
          checkpointId: null,
        }),
      })
      toast.success('Camera registered')
      setCreateOpen(false)
      setCreateStep(1)
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Register failed')
    } finally {
      setPending(false)
    }
  }

  async function confirmEdit() {
    if (!editing) return
    if (!form.address || form.lng == null || form.lat == null) {
      toast.error('Search the map and pick an exact location')
      setEditStep(2)
      return
    }
    setPending(true)
    try {
      await api(`/cameras/${editing.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: form.name.trim().slice(0, 80),
          address: form.address.trim().slice(0, 160),
          district: form.district,
          type: form.type,
          location: {
            type: 'Point',
            coordinates: [form.lng, form.lat],
          },
        }),
      })
      toast.success('Camera updated')
      setEditOpen(false)
      setEditing(null)
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Update failed')
    } finally {
      setPending(false)
    }
  }

  if (loading && cameras.length === 0) return <SkeletonCameras />

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-[32px] font-semibold tracking-tight text-[#0f172a]">{t('nav.cameras')}</h1>
          <p className="mt-1 text-[14px] text-[#64748b]">
            Demo configuration. Enabling or disabling a camera here is an administrative setting, not a verified live CCTV connection. Changes are saved and audited.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[#111827] px-5 text-[14px] font-semibold text-white transition hover:bg-black"
        >
          <Plus className="h-4 w-4" strokeWidth={2} />
          Register Camera
        </button>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Total cameras" value={stats.total} icon={Cctv} tone="white" />
        <StatCard label="Active (enabled)" value={stats.active} icon={Signal} tone="green" />
        <StatCard label="Inactive (disabled)" value={stats.inactive} icon={WifiOff} tone="rose" />
      </div>

      <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94a3b8]" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search name, address…"
              className="h-11 w-full rounded-full border border-[#e2e8f0] bg-[#F8FAFC] pl-10 pr-4 text-[14px] text-[#0f172a] outline-none transition placeholder:text-[#94a3b8] focus:border-[#111827] focus:bg-white"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <FancySelect
              value={districtFilter}
              onValueChange={setDistrictFilter}
              options={DISTRICT_FILTERS}
              className="w-[160px]"
            />
            <FancySelect
              value={statusFilter}
              onValueChange={setStatusFilter}
              options={STATUS_FILTERS}
              className="w-[140px]"
            />
            <FancySelect
              value={typeFilter}
              onValueChange={setTypeFilter}
              options={TYPE_FILTERS}
              className="w-[140px]"
            />
          </div>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-[#e2e8f0] bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-left text-sm">
            <thead className="border-b border-[#e2e8f0] bg-[#F8FAFC] text-[12px] font-semibold uppercase tracking-[0.06em] text-[#64748b]">
              <tr>
                <th className="px-4 py-3">Camera</th>
                <th className="px-4 py-3">District</th>
                <th className="px-4 py-3">Address</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-12 text-center text-[#94a3b8]">
                    No Camera match these filters.
                  </td>
                </tr>
              ) : (
                filtered.map((camera) => (
                  <tr key={camera.id} className="border-b border-[#f1f5f9] last:border-0 hover:bg-[#F8FAFC]/70">
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-3">
                        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#111827] text-white">
                          <Video className="h-4 w-4" strokeWidth={1.85} />
                        </span>
                        <div className="min-w-0">
                          <div className="truncate font-medium text-[#0f172a]">{camera.name}</div>
                          <div className="truncate text-xs capitalize text-[#64748b]">{camera.district || '—'}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-[#64748b]">{camera.district || '—'}</td>
                    <td className="max-w-[220px] px-4 py-3.5 text-[#64748b]">
                      <span className="block truncate" title={camera.address || ''}>
                        {truncateText(camera.address || '—', 36)}
                      </span>
                    </td>
                    <td className="px-4 py-3.5">
                      <span className="inline-flex rounded-full bg-[#F1F5F9] px-2.5 py-1 text-xs font-medium capitalize text-[#334155]">
                        {camera.type || 'fixed'}
                      </span>
                    </td>
                    <td className="px-4 py-3.5">
                      <StatusPill status={camera.connectionStatus} disabled={camera.disabled} />
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => openEdit(camera)}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#e2e8f0] bg-white text-[#0f172a] transition hover:bg-[#F8FAFC]"
                          aria-label="Edit"
                          title="Edit"
                        >
                          <Pencil className="h-3.5 w-3.5" strokeWidth={1.85} />
                        </button>
                        {camera.disabled ? (
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() => toggleDisabled(camera)}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#dcfce7] bg-[#f0fdf4] text-[#15803d] transition hover:bg-[#dcfce7] disabled:opacity-50"
                            aria-label="Enable"
                            title="Enable"
                          >
                            <UserCheck className="h-3.5 w-3.5" strokeWidth={1.85} />
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() => toggleDisabled(camera)}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#fef3c7] bg-[#fffbeb] text-[#b45309] transition hover:bg-[#fef3c7] disabled:opacity-50"
                            aria-label="Disable"
                            title="Disable"
                          >
                            <Ban className="h-3.5 w-3.5" strokeWidth={1.85} />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openEdit(camera)}
                          className="inline-flex h-8 items-center justify-center rounded-lg border border-[#e2e8f0] bg-white px-2.5 text-[12px] font-semibold text-[#0f172a] transition hover:bg-[#F8FAFC]"
                        >
                          Details
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <Modal
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open)
          if (!open) setCreateStep(1)
        }}
        title="Register Camera"
        bare
        className="w-[min(560px,calc(100%-2rem))] max-h-[90vh] overflow-y-auto"
      >
        <div className="flex flex-col bg-white px-6 pb-6 pt-5">
          <div className="mb-5 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={createBack}
              className="text-[13px] font-medium text-[#9ca3af] transition hover:text-[#111827]"
            >
              ← Back
            </button>
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-1.5">
                {Array.from({ length: CREATE_STEPS }, (_, i) => i + 1).map((step) => (
                  <span
                    key={step}
                    className="rounded-full transition-all"
                    style={{
                      width: createStep === step ? 28 : 18,
                      height: createStep === step ? 4 : 3,
                      background: createStep >= step ? '#111827' : '#E5E7EB',
                    }}
                  />
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  setCreateOpen(false)
                  setCreateStep(1)
                }}
                className="flex h-8 w-8 items-center justify-center rounded-full text-[#9ca3af] transition hover:bg-[#F4F4F5] hover:text-[#111827]"
                aria-label="Close"
              >
                <X className="h-4 w-4" strokeWidth={1.85} />
              </button>
            </div>
          </div>

          {createStep === 1 ? (
            <>
              <h2 className="text-[26px] font-semibold leading-tight tracking-tight text-[#0a0a0a]">
                Camera type
              </h2>
              <p className="mt-2 text-[14px] leading-relaxed text-[#9ca3af]">
                Choose how this Camera is mounted.
              </p>
              <div className="mt-5 border-t border-[#EFEFEF]" />
              <div className="mt-4 space-y-2">
                {CAMERA_TYPES.map((item) => {
                  const active = form.type === item.value
                  return (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => setForm({ ...form, type: item.value })}
                      className={`flex w-full items-start gap-3 rounded-[14px] border px-3.5 py-3 text-left transition ${
                        active
                          ? 'border-[#111827] bg-[#FAFAFA]'
                          : 'border-[#E8E8E8] bg-white hover:border-[#CFCFCF]'
                      }`}
                    >
                      <span
                        className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
                          active ? 'bg-[#111827] text-white' : 'bg-[#F4F4F5] text-[#52525b]'
                        }`}
                      >
                        <Cctv className="h-3.5 w-3.5" strokeWidth={1.85} />
                      </span>
                      <span>
                        <span className="block text-[14px] font-medium text-[#0a0a0a]">{item.label}</span>
                        <span className="mt-0.5 block text-[12px] text-[#9ca3af]">{item.detail}</span>
                      </span>
                    </button>
                  )
                })}
              </div>
              <button
                type="button"
                onClick={createContinue}
                className="mt-6 flex h-12 w-full items-center justify-center rounded-full bg-[#111827] text-[15px] font-semibold text-white transition hover:bg-black"
              >
                Continue
              </button>
            </>
          ) : null}

          {createStep === 2 ? (
            <>
              <h2 className="text-[26px] font-semibold leading-tight tracking-tight text-[#0a0a0a]">
                Name
              </h2>
              <p className="mt-2 text-[14px] leading-relaxed text-[#9ca3af]">
                Give this Camera a clear label.
              </p>
              <div className="mt-5 border-t border-[#EFEFEF]" />
              <div className="mt-4 space-y-3.5">
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium text-[#52525b]">Name</span>
                  <input
                    value={form.name}
                    onChange={(event) => setForm({ ...form, name: event.target.value })}
                    className="h-12 w-full rounded-[12px] border border-[#E8E8E8] bg-white px-3.5 text-[15px] text-[#0a0a0a] outline-none transition placeholder:text-[#b0b0b0] focus:border-[#111827]"
                    placeholder="e.g. KM4 North"
                    autoFocus
                  />
                </label>
              </div>
              <button
                type="button"
                onClick={createContinue}
                className="mt-6 flex h-12 w-full items-center justify-center rounded-full bg-[#111827] text-[15px] font-semibold text-white transition hover:bg-black"
              >
                Continue
              </button>
            </>
          ) : null}

          {createStep === 3 ? (
            <>
              <h2 className="text-[26px] font-semibold leading-tight tracking-tight text-[#0a0a0a]">
                Location
              </h2>
              <p className="mt-2 text-[14px] leading-relaxed text-[#9ca3af]">
                Pick district, then search the map for the exact pin.
              </p>
              <div className="mt-5 border-t border-[#EFEFEF]" />
              <div className="mt-4 space-y-3.5">
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium text-[#52525b]">District</span>
                  <FancySelect
                    value={form.district}
                    onValueChange={(value) => setForm({ ...form, district: value })}
                    options={DISTRICTS.map((district) => ({ value: district, label: district }))}
                    triggerClassName="h-12 rounded-[12px] border-[#E8E8E8] text-[15px]"
                  />
                </label>
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium text-[#52525b]">Address</span>
                  <AddressAutocomplete
                    value={form.addressQuery}
                    selectedId={form.placeId || null}
                    onQueryChange={(addressQuery) =>
                      setForm({
                        ...form,
                        addressQuery,
                        placeId: '',
                        address: '',
                        lng: null,
                        lat: null,
                      })
                    }
                    onSelect={applyPlace}
                  />
                </label>
                {form.placeId && form.address ? (
                  <div className="flex items-start gap-3 rounded-[14px] border border-[#E8E8E8] bg-[#FAFAFA] px-3.5 py-3">
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#111827] text-white">
                      <MapPin className="h-3.5 w-3.5" strokeWidth={1.85} />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-[14px] font-medium text-[#0a0a0a]" title={form.address}>
                        {form.addressQuery || form.address}
                      </p>
                      <p className="mt-0.5 text-[12px] text-[#9ca3af]">
                        {form.district} · map pin set
                      </p>
                    </div>
                  </div>
                ) : null}
              </div>
              <div className="mt-5 space-y-3 rounded-[14px] border border-[#E8E8E8] bg-[#FAFAFA] p-4 text-sm">
                <div className="flex justify-between gap-3">
                  <span className="text-[#9ca3af]">Name</span>
                  <span className="font-medium text-[#0a0a0a]">{form.name || '—'}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-[#9ca3af]">Type</span>
                  <span className="font-medium capitalize text-[#0a0a0a]">{form.type}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-[#9ca3af]">District</span>
                  <span className="font-medium text-[#0a0a0a]">{form.district}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-[#9ca3af]">Address</span>
                  <span className="max-w-[60%] truncate text-right font-medium text-[#0a0a0a]" title={form.address}>
                    {form.addressQuery || form.address || 'Pick from map'}
                  </span>
                </div>
              </div>
              <button
                type="button"
                disabled={pending}
                onClick={confirmCreate}
                className="mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#111827] text-[15px] font-semibold text-white transition hover:bg-black disabled:opacity-60"
              >
                {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                Confirm & register
              </button>
            </>
          ) : null}
        </div>
      </Modal>

      <Modal
        open={editOpen}
        onOpenChange={(open) => {
          setEditOpen(open)
          if (!open) {
            setEditStep(1)
            setEditing(null)
          }
        }}
        title="Edit Camera"
        bare
        className="w-[min(560px,calc(100%-2rem))] max-h-[90vh] overflow-y-auto"
      >
        <div className="flex flex-col bg-white px-6 pb-6 pt-5">
          <div className="mb-5 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                if (editStep > 1) setEditStep(1)
                else setEditOpen(false)
              }}
              className="text-[13px] font-medium text-[#9ca3af] transition hover:text-[#111827]"
            >
              ← Back
            </button>
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-1.5">
                {[1, 2].map((step) => (
                  <span
                    key={step}
                    className="rounded-full transition-all"
                    style={{
                      width: editStep === step ? 28 : 18,
                      height: editStep === step ? 4 : 3,
                      background: editStep >= step ? '#111827' : '#E5E7EB',
                    }}
                  />
                ))}
              </div>
              <button
                type="button"
                onClick={() => setEditOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full text-[#9ca3af] transition hover:bg-[#F4F4F5] hover:text-[#111827]"
                aria-label="Close"
              >
                <X className="h-4 w-4" strokeWidth={1.85} />
              </button>
            </div>
          </div>

          {editStep === 1 ? (
            <>
              <h2 className="text-[26px] font-semibold leading-tight tracking-tight text-[#0a0a0a]">
                Edit Camera
              </h2>
              <p className="mt-2 text-[14px] leading-relaxed text-[#9ca3af]">
                Update identity and camera type.
              </p>
              <div className="mt-5 border-t border-[#EFEFEF]" />
              <div className="mt-4 space-y-3.5">
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium text-[#52525b]">Name</span>
                  <input
                    value={form.name}
                    onChange={(event) => setForm({ ...form, name: event.target.value })}
                    className="h-12 w-full rounded-[12px] border border-[#E8E8E8] bg-white px-3.5 text-[15px] text-[#0a0a0a] outline-none transition focus:border-[#111827]"
                    autoFocus
                  />
                </label>
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium text-[#52525b]">Type</span>
                  <FancySelect
                    value={form.type}
                    onValueChange={(value) => setForm({ ...form, type: value })}
                    options={CAMERA_TYPES.map((item) => ({ value: item.value, label: item.label }))}
                    triggerClassName="h-12 rounded-[12px] border-[#E8E8E8] text-[15px]"
                  />
                </label>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (form.name.trim().length < 2) {
                    toast.error('Enter a name')
                    return
                  }
                  setEditStep(2)
                }}
                className="mt-6 flex h-12 w-full items-center justify-center rounded-full bg-[#111827] text-[15px] font-semibold text-white transition hover:bg-black"
              >
                Continue
              </button>
            </>
          ) : (
            <>
              <h2 className="text-[26px] font-semibold leading-tight tracking-tight text-[#0a0a0a]">
                Location
              </h2>
              <p className="mt-2 text-[14px] leading-relaxed text-[#9ca3af]">
                District and map address for this Camera.
              </p>
              <div className="mt-5 border-t border-[#EFEFEF]" />
              <div className="mt-4 space-y-3.5">
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium text-[#52525b]">District</span>
                  <FancySelect
                    value={form.district}
                    onValueChange={(value) => setForm({ ...form, district: value })}
                    options={DISTRICTS.map((district) => ({ value: district, label: district }))}
                    triggerClassName="h-12 rounded-[12px] border-[#E8E8E8] text-[15px]"
                  />
                </label>
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium text-[#52525b]">Address</span>
                  <AddressAutocomplete
                    value={form.addressQuery}
                    selectedId={form.placeId || null}
                    onQueryChange={(addressQuery) =>
                      setForm({
                        ...form,
                        addressQuery,
                        placeId: '',
                        address: '',
                        lng: null,
                        lat: null,
                      })
                    }
                    onSelect={applyPlace}
                  />
                </label>
                {form.address && form.lng != null ? (
                  <div className="flex items-start gap-3 rounded-[14px] border border-[#E8E8E8] bg-[#FAFAFA] px-3.5 py-3">
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#111827] text-white">
                      <MapPin className="h-3.5 w-3.5" strokeWidth={1.85} />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-[14px] font-medium text-[#0a0a0a]" title={form.address}>
                        {form.addressQuery || form.address}
                      </p>
                      <p className="mt-0.5 text-[12px] text-[#9ca3af]">{form.district} · map pin set</p>
                    </div>
                  </div>
                ) : null}
              </div>
              <button
                type="button"
                disabled={pending}
                onClick={confirmEdit}
                className="mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#111827] text-[15px] font-semibold text-white transition hover:bg-black disabled:opacity-60"
              >
                {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                Save changes
              </button>
            </>
          )}
        </div>
      </Modal>
    </div>
  )
}
