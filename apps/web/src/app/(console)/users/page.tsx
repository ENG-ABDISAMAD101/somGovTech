'use client'

import { FormEvent, useEffect, useMemo, useState } from 'react'
import {
  Ban,
  CheckCircle2,
  Loader2,
  Map,
  MapPin,
  Pencil,
  Plus,
  Search,
  Shield,
  UserCheck,
  UserX,
  Users as UsersIcon,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { DISTRICTS } from '@somgov/shared'
import { FancySelect, Modal } from '@somgov/ui'
import { AddressAutocomplete } from '@/components/address-autocomplete'
import { useApi } from '@/lib/auth'
import { useI18n } from '@/lib/i18n'
import type { MogadishuPlace } from '@/lib/mogadishu-places'

type UserRow = {
  id: string
  name: string
  email: string
  role: string
  disabled?: boolean
  districts?: string[]
  checkpointIds?: string[]
  ministryIds?: string[]
  createdAt?: string
}

type Checkpoint = {
  id: string
  name: string
  district?: string
  address?: string
  status?: string
  location?: { type: 'Point'; coordinates: [number, number] }
}

function checkpointCoords(cp: Checkpoint | undefined): { lng: number; lat: number } | null {
  const c = cp?.location?.coordinates
  if (!c || c.length < 2 || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) return null
  return { lng: c[0], lat: c[1] }
}

function truncateScope(text: string, max = 28) {
  const t = text.trim()
  if (t.length <= max) return t
  return `${t.slice(0, max - 1).trimEnd()}…`
}

const CREATABLE_ROLES = [
  {
    value: 'TRAFFIC_USER',
    label: 'Traffic user',
    detail: 'District traffic ops, maps, and incidents.',
    icon: Map,
  },
  {
    value: 'CHECKPOINT_USER',
    label: 'Checkpoint user',
    detail: 'Plate checks at a map checkpoint desk.',
    icon: Shield,
  },
] as const

const CREATE_STEPS = 4

const ASSIGNABLE_ROLES = CREATABLE_ROLES

const ROLE_FILTERS = [
  { value: 'all', label: 'All roles' },
  { value: 'SUPER_ADMIN', label: 'Super admin' },
  { value: 'ADMIN', label: 'Admin' },
  ...CREATABLE_ROLES,
]

const STATUS_FILTERS = [
  { value: 'all', label: 'All status' },
  { value: 'active', label: 'Active' },
  { value: 'disabled', label: 'Disabled' },
]

function roleLabel(role: string) {
  return role.replaceAll('_', ' ')
}

function StatCard({
  label,
  value,
  icon: Icon,
  tone,
}: {
  label: string
  value: number
  icon: typeof UsersIcon
  tone: 'white' | 'green' | 'amber' | 'blue' | 'rose'
}) {
  const tones = {
    white: 'bg-white border-[#e2e8f0] text-[#0f172a]',
    green: 'bg-[#f0fdf4] border-[#dcfce7] text-[#15803d]',
    amber: 'bg-[#fffbeb] border-[#fef3c7] text-[#b45309]',
    blue: 'bg-[#eff6ff] border-[#dbeafe] text-[#1d4ed8]',
    rose: 'bg-[#fff1f2] border-[#ffe4e6] text-[#e11d48]',
  }
  return (
    <article className={`rounded-2xl border p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] ${tones[tone]}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[13px] font-medium text-[#64748b]">{label}</p>
          <p className="mt-3 text-[32px] font-semibold leading-none tracking-tight text-[#0f172a]">{value}</p>
        </div>
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/80 text-current">
          <Icon className="h-[18px] w-[18px]" strokeWidth={1.85} />
        </span>
      </div>
    </article>
  )
}

function SkeletonUsers() {
  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <div className="skeleton h-9 w-48" />
        <div className="skeleton h-4 w-72" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="rounded-2xl border border-[#e2e8f0] bg-white p-5">
            <div className="skeleton h-4 w-24" />
            <div className="skeleton mt-6 h-9 w-16" />
          </div>
        ))}
      </div>
      <div className="skeleton h-64 w-full rounded-2xl" />
    </div>
  )
}

export default function UsersPage() {
  const { api } = useApi()
  const { t } = useI18n()
  const [users, setUsers] = useState<UserRow[]>([])
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([])
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [roleFilter, setRoleFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')

  const [createOpen, setCreateOpen] = useState(false)
  const [createStep, setCreateStep] = useState(1)
  const [assignOpen, setAssignOpen] = useState(false)
  const [assignStep, setAssignStep] = useState(1)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [selected, setSelected] = useState<UserRow | null>(null)
  const [confirmAction, setConfirmAction] = useState<'disable' | 'enable' | null>(null)

  const [createForm, setCreateForm] = useState({
    name: '',
    email: '',
    password: '',
    role: 'TRAFFIC_USER',
    district: DISTRICTS[0] ?? 'Hodan',
    checkpointId: '',
    addressQuery: '',
    placeId: '' as string,
    address: '',
    checkpointLng: null as number | null,
    checkpointLat: null as number | null,
  })

  const [assignForm, setAssignForm] = useState({
    role: 'TRAFFIC_USER',
    district: DISTRICTS[0] ?? 'Hodan',
    checkpointId: '',
    addressQuery: '',
    placeId: '' as string,
    address: '',
    checkpointLng: null as number | null,
    checkpointLat: null as number | null,
  })

  async function load() {
    setLoading(true)
    try {
      const [usersBody, checkpointsBody] = await Promise.all([
        api<{ users: UserRow[] }>('/users'),
        api<{ checkpoints: Checkpoint[] }>('/checkpoints').catch(() => ({ checkpoints: [] })),
      ])
      setUsers(usersBody.users)
      setCheckpoints(checkpointsBody.checkpoints ?? [])
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load users')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [api])

  const managedUsers = useMemo(() => users.filter((user) => user.role !== 'PUBLIC'), [users])

  const stats = useMemo(() => {
    const active = managedUsers.filter((u) => !u.disabled).length
    const disabled = managedUsers.filter((u) => u.disabled).length
    const ops = managedUsers.filter((u) => u.role === 'TRAFFIC_USER' || u.role === 'CHECKPOINT_USER').length
    return { total: managedUsers.length, active, disabled, ops }
  }, [managedUsers])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return managedUsers.filter((user) => {
      if (roleFilter !== 'all' && user.role !== roleFilter) return false
      if (statusFilter === 'active' && user.disabled) return false
      if (statusFilter === 'disabled' && !user.disabled) return false
      if (!q) return true
      return (
        user.name.toLowerCase().includes(q) ||
        user.email.toLowerCase().includes(q) ||
        user.role.toLowerCase().includes(q)
      )
    })
  }, [managedUsers, query, roleFilter, statusFilter])

  function openCreate() {
    setCreateForm({
      name: '',
      email: '',
      password: '',
      role: 'TRAFFIC_USER',
      district: DISTRICTS[0] ?? 'Hodan',
      checkpointId: '',
      addressQuery: '',
      placeId: '',
      address: '',
      checkpointLng: null,
      checkpointLat: null,
    })
    setCreateStep(1)
    setCreateOpen(true)
  }

  function applyPlace(
    setter: typeof setCreateForm | typeof setAssignForm,
    form: typeof createForm | typeof assignForm,
    place: MogadishuPlace,
  ) {
    setter({
      ...form,
      addressQuery: place.label,
      placeId: place.id,
      address: place.address,
      district: place.district,
      checkpointLng: place.coordinates[0],
      checkpointLat: place.coordinates[1],
      checkpointId: '',
    } as never)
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
      if (!createForm.role || createForm.role === 'ADMIN' || createForm.role === 'SUPER_ADMIN') {
        toast.error('Choose a non-admin role')
        return
      }
      setCreateStep(2)
      return
    }
    if (createStep === 2) {
      if (createForm.name.trim().length < 2 || !createForm.email.includes('@')) {
        toast.error('Enter a valid name and email')
        return
      }
      setCreateStep(3)
      return
    }
    if (createStep === 3) {
      if (createForm.password.length < 8) {
        toast.error('Password must be at least 8 characters')
        return
      }
      if (createForm.role === 'CHECKPOINT_USER') {
        if (!createForm.placeId || createForm.checkpointLng == null || createForm.checkpointLat == null) {
          toast.error('Type an address and choose the exact location')
          return
        }
      }
      setCreateStep(4)
    }
  }

  function openAssign(user: UserRow) {
    if (user.role === 'SUPER_ADMIN' || user.role === 'ADMIN') {
      toast.error('Admin accounts are managed separately.')
      return
    }
    if (user.role === 'PUBLIC') {
      toast.error('Public accounts are not managed here.')
      return
    }
    const cpId = user.checkpointIds?.[0] ?? ''
    const cp = checkpoints.find((row) => row.id === cpId)
    const coords = checkpointCoords(cp)
    setSelected(user)
    setAssignForm({
      role: ASSIGNABLE_ROLES.some((r) => r.value === user.role) ? user.role : 'TRAFFIC_USER',
      district: cp?.district ?? user.districts?.[0] ?? DISTRICTS[0] ?? 'Hodan',
      checkpointId: cpId,
      addressQuery: cp?.name || cp?.address || '',
      placeId: cp ? cp.id : '',
      address: cp?.address || cp?.name || '',
      checkpointLng: coords?.lng ?? null,
      checkpointLat: coords?.lat ?? null,
    })
    setAssignStep(1)
    setAssignOpen(true)
  }

  async function ensureCheckpoint(input: {
    label: string
    address: string
    district: string
    checkpointLng: number
    checkpointLat: number
  }) {
    const label = input.label.trim().slice(0, 80)
    const address = input.address.trim().slice(0, 160)
    const created = await api<{ id: string }>('/checkpoints', {
      method: 'POST',
      body: JSON.stringify({
        name: label.length >= 2 ? label : address.slice(0, 80),
        district: input.district,
        address: address.length >= 2 ? address : label.slice(0, 160),
        location: {
          type: 'Point',
          coordinates: [input.checkpointLng, input.checkpointLat],
        },
        assignedUserIds: [],
        cameraIds: [],
        status: 'active',
      }),
    })
    return created.id
  }

  function askDisable(user: UserRow) {
    setAssignOpen(false)
    setSelected(user)
    setConfirmAction('disable')
    setConfirmOpen(true)
  }

  function askEnable(user: UserRow) {
    setAssignOpen(false)
    setSelected(user)
    setConfirmAction('enable')
    setConfirmOpen(true)
  }

  async function submitCreate(event: FormEvent) {
    event.preventDefault()
    createContinue()
  }

  async function confirmCreate() {
    setPending(true)
    try {
      let checkpointIds: string[] = []
      if (createForm.role === 'CHECKPOINT_USER') {
        if (!createForm.placeId || !createForm.address || createForm.checkpointLng == null || createForm.checkpointLat == null) {
          toast.error('Choose an exact address from the list')
          setCreateStep(3)
          return
        }
        const checkpointId = await ensureCheckpoint({
          label: createForm.addressQuery || createForm.address,
          address: createForm.address,
          district: createForm.district,
          checkpointLng: createForm.checkpointLng,
          checkpointLat: createForm.checkpointLat,
        })
        checkpointIds = [checkpointId]
      }

      await api('/users', {
        method: 'POST',
        body: JSON.stringify({
          name: createForm.name,
          email: createForm.email,
          password: createForm.password,
          role: createForm.role,
          districts: createForm.role === 'TRAFFIC_USER' ? [createForm.district] : [],
          checkpointIds,
          ministryIds: [],
        }),
      })
      toast.success('User created')
      setCreateOpen(false)
      setCreateStep(1)
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Create failed')
      setCreateStep(3)
    } finally {
      setPending(false)
    }
  }

  async function confirmAssign() {
    if (!selected) return
    setPending(true)
    try {
      let checkpointIds: string[] = []
      if (assignForm.role === 'CHECKPOINT_USER') {
        if (!assignForm.address || assignForm.checkpointLng == null || assignForm.checkpointLat == null) {
          toast.error('Choose an exact address from the list')
          setAssignStep(1)
          return
        }
        // Keep existing checkpoint when edit opens with the same pin (no new map pick).
        if (assignForm.checkpointId && assignForm.placeId === assignForm.checkpointId) {
          checkpointIds = [assignForm.checkpointId]
        } else {
          const checkpointId = await ensureCheckpoint({
            label: assignForm.addressQuery || assignForm.address,
            address: assignForm.address,
            district: assignForm.district,
            checkpointLng: assignForm.checkpointLng,
            checkpointLat: assignForm.checkpointLat,
          })
          checkpointIds = [checkpointId]
        }
      }

      await api(`/users/${selected.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          role: assignForm.role,
          districts: assignForm.role === 'TRAFFIC_USER' ? [assignForm.district] : [],
          checkpointIds,
        }),
      })
      toast.success('Assignment updated')
      setAssignOpen(false)
      setAssignStep(1)
      setSelected(null)
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Update failed')
    } finally {
      setPending(false)
    }
  }

  async function runConfirmed() {
    if (!selected || !confirmAction) return
    setPending(true)
    try {
      if (confirmAction === 'disable') {
        await api(`/users/${selected.id}/disable`, { method: 'POST' })
        toast.success('User disabled')
      } else if (confirmAction === 'enable') {
        await api(`/users/${selected.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ disabled: false }),
        })
        toast.success('User enabled')
      }
      setConfirmOpen(false)
      setConfirmAction(null)
      setSelected(null)
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Action failed')
    } finally {
      setPending(false)
    }
  }

  if (loading) return <SkeletonUsers />

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-serif text-[40px] font-semibold leading-none tracking-tight text-[#0f172a]">
            {t('nav.users')}
          </h1>
          <p className="mt-3 max-w-xl text-[15px] text-[#64748b]">
            Manage traffic and checkpoint accounts. Public users are not managed here.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex h-10 items-center gap-2 rounded-[10px] bg-[#111828] px-4 text-sm font-semibold text-white transition hover:bg-[#1a2233]"
        >
          <Plus className="h-4 w-4" strokeWidth={2} />
          Create user
        </button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Total users" value={stats.total} icon={UsersIcon} tone="white" />
        <StatCard label="Active" value={stats.active} icon={UserCheck} tone="green" />
        <StatCard label="Disabled" value={stats.disabled} icon={UserX} tone="rose" />
        <StatCard label="Ops roles" value={stats.ops} icon={Shield} tone="blue" />
      </div>

      {/* Search + filters — shadcn-style toolbar */}
      <div className="rounded-2xl border border-[#e2e8f0] bg-white p-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94a3b8]" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search name, email, role…"
              className="h-10 w-full rounded-xl border border-[#e2e8f0] bg-[#F8FAFC] pl-9 pr-3 text-sm text-[#0f172a] outline-none transition placeholder:text-[#94a3b8] focus:border-[#cbd5e1] focus:bg-white"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <FancySelect
              value={roleFilter}
              onValueChange={setRoleFilter}
              options={ROLE_FILTERS.map((item) => ({ value: item.value, label: item.label }))}
              className="w-[180px]"
            />
            <FancySelect
              value={statusFilter}
              onValueChange={setStatusFilter}
              options={STATUS_FILTERS.map((item) => ({ value: item.value, label: item.label }))}
              className="w-[150px]"
            />
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="overflow-hidden rounded-2xl border border-[#e2e8f0] bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="border-b border-[#e2e8f0] bg-[#F8FAFC] text-[12px] font-semibold uppercase tracking-[0.06em] text-[#64748b]">
              <tr>
                <th className="px-4 py-3">User</th>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">Scope</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-12 text-center text-[#94a3b8]">
                    No users match these filters.
                  </td>
                </tr>
              ) : (
                filtered.map((user) => (
                  <tr key={user.id} className="border-b border-[#f1f5f9] last:border-0 hover:bg-[#F8FAFC]/70">
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-3">
                        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#F1F5F9] text-[11px] font-semibold text-[#0f172a]">
                          {user.name
                            .split(/\s+/)
                            .slice(0, 2)
                            .map((p) => p[0]?.toUpperCase() ?? '')
                            .join('')}
                        </span>
                        <div className="min-w-0">
                          <div className="truncate font-medium text-[#0f172a]">{user.name}</div>
                          <div className="truncate text-xs text-[#64748b]">{user.email}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <span className="inline-flex rounded-full bg-[#F1F5F9] px-2.5 py-1 text-xs font-medium text-[#334155]">
                        {roleLabel(user.role)}
                      </span>
                    </td>
                    <td className="max-w-[200px] px-4 py-3.5 text-[#64748b]">
                      {(() => {
                        if (user.role === 'TRAFFIC_USER') {
                          const text = user.districts?.join(', ') || '—'
                          return (
                            <span className="block truncate" title={text}>
                              {truncateScope(text)}
                            </span>
                          )
                        }
                        if (user.role === 'CHECKPOINT_USER') {
                          const cp = checkpoints.find((row) => row.id === user.checkpointIds?.[0])
                          const text = cp?.name || cp?.address || (user.checkpointIds?.length ? 'Checkpoint' : '—')
                          return (
                            <span className="block truncate" title={cp?.address || text}>
                              {truncateScope(text)}
                            </span>
                          )
                        }
                        return '—'
                      })()}
                    </td>
                    <td className="px-4 py-3.5">
                      {user.disabled ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#e11d48]">
                          <span className="h-1.5 w-1.5 rounded-full bg-[#e11d48]" />
                          Disabled
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#15803d]">
                          <span className="h-1.5 w-1.5 rounded-full bg-[#22c55e]" />
                          Active
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => openAssign(user)}
                          disabled={user.role === 'SUPER_ADMIN' || user.role === 'ADMIN'}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#e2e8f0] bg-white text-[#0f172a] transition hover:bg-[#F8FAFC] disabled:cursor-not-allowed disabled:opacity-40"
                          aria-label="Edit"
                          title="Edit"
                        >
                          <Pencil className="h-3.5 w-3.5" strokeWidth={1.85} />
                        </button>
                        {user.disabled ? (
                          <button
                            type="button"
                            onClick={() => askEnable(user)}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#dcfce7] bg-[#f0fdf4] text-[#15803d] transition hover:bg-[#dcfce7]"
                            aria-label="Enable"
                            title="Enable"
                          >
                            <UserCheck className="h-3.5 w-3.5" strokeWidth={1.85} />
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => askDisable(user)}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#fef3c7] bg-[#fffbeb] text-[#b45309] transition hover:bg-[#fef3c7]"
                            aria-label="Disable"
                            title="Disable"
                          >
                            <Ban className="h-3.5 w-3.5" strokeWidth={1.85} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between border-t border-[#e2e8f0] px-4 py-3 text-xs text-[#64748b]">
          <span>
            Showing {filtered.length} of {managedUsers.length}
          </span>
        </div>
      </div>

      {/* Create user — multi-step B&W wizard */}
      <Modal
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open)
          if (!open) setCreateStep(1)
        }}
        title="Create user"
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
                {Array.from({ length: CREATE_STEPS }).map((_, index) => {
                  const step = index + 1
                  const active = step === createStep
                  const done = step < createStep
                  return (
                    <span
                      key={step}
                      className="rounded-full transition-all"
                      style={{
                        width: active ? 28 : 18,
                        height: active ? 4 : 3,
                        background: active || done ? '#111827' : '#E5E7EB',
                      }}
                    />
                  )
                })}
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
                What role is this user?
              </h2>
              <p className="mt-2 text-[14px] leading-relaxed text-[#9ca3af]">
                Choose how they will use SOMGOV. Admin roles cannot be created here.
              </p>
              <div className="mt-5 border-t border-[#EFEFEF]" />
              <div className="mt-4 space-y-2.5">
                {CREATABLE_ROLES.map((role) => {
                  const Icon = role.icon
                  const selectedRole = createForm.role === role.value
                  return (
                    <button
                      key={role.value}
                      type="button"
                      onClick={() => setCreateForm({ ...createForm, role: role.value })}
                      className={`flex w-full items-center gap-3.5 rounded-[14px] border px-4 py-3.5 text-left transition ${
                        selectedRole
                          ? 'border-[#111827] bg-[#FAFAFA] shadow-[0_0_0_1px_#111827]'
                          : 'border-[#E8E8E8] bg-white hover:border-[#CFCFCF]'
                      }`}
                    >
                      <span
                        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                          selectedRole ? 'bg-[#111827] text-white' : 'bg-[#F4F4F5] text-[#52525b]'
                        }`}
                      >
                        <Icon className="h-[18px] w-[18px]" strokeWidth={1.7} />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-[15px] font-semibold text-[#0a0a0a]">{role.label}</span>
                        <span className="mt-0.5 block text-[13px] text-[#9ca3af]">{role.detail}</span>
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
                Profile details
              </h2>
              <p className="mt-2 text-[14px] leading-relaxed text-[#9ca3af]">
                Name and email for the new account.
              </p>
              <div className="mt-5 border-t border-[#EFEFEF]" />
              <div className="mt-4 space-y-3.5">
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium text-[#52525b]">Name</span>
                  <input
                    value={createForm.name}
                    onChange={(event) => setCreateForm({ ...createForm, name: event.target.value })}
                    className="h-12 w-full rounded-[12px] border border-[#E8E8E8] bg-white px-3.5 text-[15px] text-[#0a0a0a] outline-none transition placeholder:text-[#b0b0b0] focus:border-[#111827]"
                    placeholder="Full name"
                    autoFocus
                  />
                </label>
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium text-[#52525b]">Email</span>
                  <input
                    type="email"
                    value={createForm.email}
                    onChange={(event) => setCreateForm({ ...createForm, email: event.target.value })}
                    className="h-12 w-full rounded-[12px] border border-[#E8E8E8] bg-white px-3.5 text-[15px] text-[#0a0a0a] outline-none transition placeholder:text-[#b0b0b0] focus:border-[#111827]"
                    placeholder="name@agency.gov.so"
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
            <form
              onSubmit={submitCreate}
              className="flex flex-col"
            >
              <h2 className="text-[26px] font-semibold leading-tight tracking-tight text-[#0a0a0a]">
                Access & scope
              </h2>
              <p className="mt-2 text-[14px] leading-relaxed text-[#9ca3af]">
                {createForm.role === 'CHECKPOINT_USER'
                  ? 'Password and address — type a place, then pick the exact spot.'
                  : 'Set a password and district scope.'}
              </p>
              <div className="mt-5 border-t border-[#EFEFEF]" />
              <div className="mt-4 space-y-3.5">
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium text-[#52525b]">Password</span>
                  <input
                    required
                    type="password"
                    minLength={8}
                    value={createForm.password}
                    onChange={(event) => setCreateForm({ ...createForm, password: event.target.value })}
                    className="h-12 w-full rounded-[12px] border border-[#E8E8E8] bg-white px-3.5 text-[15px] text-[#0a0a0a] outline-none transition placeholder:text-[#b0b0b0] focus:border-[#111827]"
                    placeholder="At least 8 characters"
                    autoFocus
                  />
                </label>
                {createForm.role === 'TRAFFIC_USER' ? (
                  <label className="block space-y-1.5 text-sm">
                    <span className="font-medium text-[#52525b]">District</span>
                    <FancySelect
                      value={createForm.district}
                      onValueChange={(value) => setCreateForm({ ...createForm, district: value })}
                      options={DISTRICTS.map((district) => ({ value: district, label: district }))}
                      triggerClassName="h-12 rounded-[12px] border-[#E8E8E8] text-[15px]"
                    />
                  </label>
                ) : null}
                {createForm.role === 'CHECKPOINT_USER' ? (
                  <div className="space-y-3.5">
                    <label className="block space-y-1.5 text-sm">
                      <span className="font-medium text-[#52525b]">Address</span>
                      <AddressAutocomplete
                        value={createForm.addressQuery}
                        selectedId={createForm.placeId || null}
                        onQueryChange={(addressQuery) =>
                          setCreateForm({
                            ...createForm,
                            addressQuery,
                            placeId: '',
                            address: '',
                            checkpointLng: null,
                            checkpointLat: null,
                          })
                        }
                        onSelect={(place) => applyPlace(setCreateForm, createForm, place)}
                      />
                    </label>
                    {createForm.placeId ? (
                      <div className="flex items-start gap-3 rounded-[14px] border border-[#E8E8E8] bg-[#FAFAFA] px-3.5 py-3">
                        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#111827] text-white">
                          <MapPin className="h-3.5 w-3.5" strokeWidth={1.85} />
                        </span>
                        <div className="min-w-0">
                          <p className="text-[14px] font-medium text-[#0a0a0a]">{createForm.address}</p>
                          <p className="mt-0.5 text-[12px] text-[#9ca3af]">
                            {createForm.district} · pinned for checkpoint desk
                          </p>
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
              <button
                type="button"
                onClick={createContinue}
                className="mt-6 flex h-12 w-full items-center justify-center rounded-full bg-[#111827] text-[15px] font-semibold text-white transition hover:bg-black"
              >
                Continue
              </button>
            </form>
          ) : null}

          {createStep === 4 ? (
            <>
              <h2 className="text-[26px] font-semibold leading-tight tracking-tight text-[#0a0a0a]">
                Confirm create
              </h2>
              <p className="mt-2 text-[14px] leading-relaxed text-[#9ca3af]">
                Review the account before it is created.
              </p>
              <div className="mt-5 border-t border-[#EFEFEF]" />
              <div className="mt-4 space-y-3 rounded-[14px] border border-[#E8E8E8] bg-[#FAFAFA] p-4 text-sm">
                <div className="flex justify-between gap-3">
                  <span className="text-[#9ca3af]">Name</span>
                  <span className="font-medium text-[#0a0a0a]">{createForm.name}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-[#9ca3af]">Email</span>
                  <span className="font-medium text-[#0a0a0a]">{createForm.email}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-[#9ca3af]">Role</span>
                  <span className="font-medium text-[#0a0a0a]">{roleLabel(createForm.role)}</span>
                </div>
                {createForm.role === 'TRAFFIC_USER' ? (
                  <div className="flex justify-between gap-3">
                    <span className="text-[#9ca3af]">District</span>
                    <span className="font-medium text-[#0a0a0a]">{createForm.district}</span>
                  </div>
                ) : null}
                {createForm.role === 'CHECKPOINT_USER' ? (
                  <>
                    <div className="flex justify-between gap-3">
                      <span className="text-[#9ca3af]">Address</span>
                      <span
                        className="max-w-[60%] truncate text-right font-medium text-[#0a0a0a]"
                        title={createForm.addressQuery || createForm.address}
                      >
                        {truncateScope(createForm.addressQuery || createForm.address, 36)}
                      </span>
                    </div>
                    <div className="flex justify-between gap-3">
                      <span className="text-[#9ca3af]">District</span>
                      <span className="font-medium text-[#0a0a0a]">{createForm.district}</span>
                    </div>
                  </>
                ) : null}
              </div>
              <button
                type="button"
                disabled={pending}
                onClick={confirmCreate}
                className="mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#111827] text-[15px] font-semibold text-white transition hover:bg-black disabled:opacity-60"
              >
                {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                Confirm & create
              </button>
            </>
          ) : null}
        </div>
      </Modal>

      {/* Assign / update — same modal, confirm is next step (no stacked modal) */}
      <Modal
        open={assignOpen}
        onOpenChange={(open) => {
          setAssignOpen(open)
          if (!open) setAssignStep(1)
        }}
        title="Update user"
        bare
        className="w-[min(560px,calc(100%-2rem))] max-h-[90vh] overflow-y-auto"
      >
        {selected ? (
          <div className="flex flex-col bg-white px-6 pb-6 pt-5">
            <div className="mb-5 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => {
                  if (assignStep > 1) setAssignStep(1)
                  else setAssignOpen(false)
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
                        width: assignStep === step ? 28 : 18,
                        height: assignStep === step ? 4 : 3,
                        background: assignStep >= step ? '#111827' : '#E5E7EB',
                      }}
                    />
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setAssignOpen(false)
                    setAssignStep(1)
                  }}
                  className="flex h-8 w-8 items-center justify-center rounded-full text-[#9ca3af] transition hover:bg-[#F4F4F5] hover:text-[#111827]"
                  aria-label="Close"
                >
                  <X className="h-4 w-4" strokeWidth={1.85} />
                </button>
              </div>
            </div>

            {assignStep === 1 ? (
              <>
                <h2 className="text-[26px] font-semibold leading-tight tracking-tight text-[#0a0a0a]">
                  Update assignment
                </h2>
                <p className="mt-2 text-[14px] leading-relaxed text-[#9ca3af]">
                  Change role and scope for {selected.name}.
                </p>
                <div className="mt-5 border-t border-[#EFEFEF]" />
                <div className="mt-4 space-y-3.5">
                  <label className="block space-y-1.5 text-sm">
                    <span className="font-medium text-[#52525b]">Role</span>
                    <FancySelect
                      value={assignForm.role}
                      onValueChange={(value) => setAssignForm({ ...assignForm, role: value })}
                      options={ASSIGNABLE_ROLES.map((role) => ({ value: role.value, label: role.label }))}
                      triggerClassName="h-12 rounded-[12px] border-[#E8E8E8] text-[15px]"
                    />
                  </label>
                  {assignForm.role === 'TRAFFIC_USER' ? (
                    <label className="block space-y-1.5 text-sm">
                      <span className="font-medium text-[#52525b]">District</span>
                      <FancySelect
                        value={assignForm.district}
                        onValueChange={(value) => setAssignForm({ ...assignForm, district: value })}
                        options={DISTRICTS.map((district) => ({ value: district, label: district }))}
                        triggerClassName="h-12 rounded-[12px] border-[#E8E8E8] text-[15px]"
                      />
                    </label>
                  ) : null}
                  {assignForm.role === 'CHECKPOINT_USER' ? (
                    <div className="space-y-3.5">
                      <label className="block space-y-1.5 text-sm">
                        <span className="font-medium text-[#52525b]">Address</span>
                        <AddressAutocomplete
                          value={assignForm.addressQuery}
                          selectedId={assignForm.placeId || null}
                          onQueryChange={(addressQuery) =>
                            setAssignForm({
                              ...assignForm,
                              addressQuery,
                              placeId: '',
                              address: '',
                              checkpointLng: null,
                              checkpointLat: null,
                              checkpointId: '',
                            })
                          }
                          onSelect={(place) => applyPlace(setAssignForm, assignForm, place)}
                        />
                      </label>
                      {assignForm.address && assignForm.checkpointLng != null ? (
                        <div className="flex items-start gap-3 rounded-[14px] border border-[#E8E8E8] bg-[#FAFAFA] px-3.5 py-3">
                          <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#111827] text-white">
                            <MapPin className="h-3.5 w-3.5" strokeWidth={1.85} />
                          </span>
                          <div className="min-w-0">
                            <p className="truncate text-[14px] font-medium text-[#0a0a0a]" title={assignForm.address}>
                              {assignForm.addressQuery || assignForm.address}
                            </p>
                            <p className="mt-0.5 truncate text-[12px] text-[#9ca3af]" title={assignForm.address}>
                              {assignForm.district} · pinned for checkpoint desk
                            </p>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (assignForm.role === 'CHECKPOINT_USER') {
                      if (
                        !assignForm.address ||
                        assignForm.checkpointLng == null ||
                        assignForm.checkpointLat == null
                      ) {
                        toast.error('Type an address and choose the exact location')
                        return
                      }
                    }
                    setAssignStep(2)
                  }}
                  className="mt-6 flex h-12 w-full items-center justify-center rounded-full bg-[#111827] text-[15px] font-semibold text-white transition hover:bg-black"
                >
                  Continue
                </button>
              </>
            ) : (
              <>
                <h2 className="text-[26px] font-semibold leading-tight tracking-tight text-[#0a0a0a]">
                  Confirm update
                </h2>
                <p className="mt-2 text-[14px] leading-relaxed text-[#9ca3af]">
                  Apply this assignment to {selected.name}?
                </p>
                <div className="mt-5 border-t border-[#EFEFEF]" />
                <div className="mt-4 space-y-3 rounded-[14px] border border-[#E8E8E8] bg-[#FAFAFA] p-4 text-sm">
                  <div className="flex justify-between gap-3">
                    <span className="text-[#9ca3af]">Role</span>
                    <span className="font-medium text-[#0a0a0a]">{roleLabel(assignForm.role)}</span>
                  </div>
                  {assignForm.role === 'TRAFFIC_USER' ? (
                    <div className="flex justify-between gap-3">
                      <span className="text-[#9ca3af]">District</span>
                      <span className="font-medium text-[#0a0a0a]">{assignForm.district}</span>
                    </div>
                  ) : null}
                  {assignForm.role === 'CHECKPOINT_USER' ? (
                    <>
                      <div className="flex justify-between gap-3">
                        <span className="text-[#9ca3af]">Address</span>
                        <span
                          className="max-w-[60%] truncate text-right font-medium text-[#0a0a0a]"
                          title={assignForm.addressQuery || assignForm.address}
                        >
                          {truncateScope(assignForm.addressQuery || assignForm.address, 36)}
                        </span>
                      </div>
                      <div className="flex justify-between gap-3">
                        <span className="text-[#9ca3af]">District</span>
                        <span className="font-medium text-[#0a0a0a]">{assignForm.district}</span>
                      </div>
                    </>
                  ) : null}
                </div>
                <button
                  type="button"
                  disabled={pending}
                  onClick={confirmAssign}
                  className="mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#111827] text-[15px] font-semibold text-white transition hover:bg-black disabled:opacity-60"
                >
                  {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                  Confirm & save
                </button>
              </>
            )}
          </div>
        ) : null}
      </Modal>

      {/* Disable / enable confirmation — standalone B&W card with X */}
      <Modal
        open={confirmOpen}
        onOpenChange={(open) => {
          setConfirmOpen(open)
          if (!open) setConfirmAction(null)
        }}
        title="Confirm action"
        bare
      >
        <div className="flex flex-col bg-white px-6 pb-6 pt-5">
          <div className="mb-5 flex items-center justify-between">
            <button
              type="button"
              onClick={() => {
                setConfirmOpen(false)
                setConfirmAction(null)
              }}
              className="text-[13px] font-medium text-[#9ca3af] transition hover:text-[#111827]"
            >
              ← Back
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmOpen(false)
                setConfirmAction(null)
              }}
              className="flex h-8 w-8 items-center justify-center rounded-full text-[#9ca3af] transition hover:bg-[#F4F4F5] hover:text-[#111827]"
              aria-label="Close"
            >
              <X className="h-4 w-4" strokeWidth={1.85} />
            </button>
          </div>
          <h2 className="text-[26px] font-semibold leading-tight tracking-tight text-[#0a0a0a]">
            {confirmAction === 'disable' ? 'Disable user?' : null}
            {confirmAction === 'enable' ? 'Enable user?' : null}
          </h2>
          <p className="mt-2 text-[14px] leading-relaxed text-[#9ca3af]">
            {confirmAction === 'disable'
              ? `${selected?.name}'s sessions will end immediately.`
              : null}
            {confirmAction === 'enable' ? `${selected?.name} will be able to sign in again.` : null}
          </p>
          <div className="mt-5 border-t border-[#EFEFEF]" />
          <button
            type="button"
            disabled={pending}
            onClick={runConfirmed}
            className={`mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-full text-[15px] font-semibold text-white transition disabled:opacity-60 ${
              confirmAction === 'disable' ? 'bg-[#e11d48] hover:bg-[#be123c]' : 'bg-[#111827] hover:bg-black'
            }`}
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
            Confirm
          </button>
        </div>
      </Modal>
    </div>
  )
}
