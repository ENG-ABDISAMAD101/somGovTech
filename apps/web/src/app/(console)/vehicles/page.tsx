'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import {
  Ban,
  Car,
  CheckCircle2,
  Eye,
  ImagePlus,
  Loader2,
  Pencil,
  Plus,
  Search,
  ShieldAlert,
  Upload,
  User,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  DISTRICTS,
  VEHICLE_CATEGORIES,
  VEHICLE_CATEGORY_LABELS,
} from '@somgov/shared'
import { FancySelect, Modal } from '@somgov/ui'
import { hasPermission } from '@somgov/shared'
import { API, useApi, useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n'
import { PageSkeleton, type SkeletonColumn } from '@/components/skeletons'

type VehicleRow = {
  id: string
  plate: { raw: string; normalized?: string }
  category: string
  district: string
  status?: string
  taxStatus?: string
  taxSummary?: { paymentStatus?: string; outstandingBalance?: number; dueState?: string; overdueCount?: number } | null
  source?: string
  hasImage?: boolean
  owner?: { name?: string; phone?: string | null } | null
}

const CREATE_STEPS = 4
const EDIT_STEPS = 4

const DISTRICT_FILTERS = [
  { value: 'all', label: 'All districts' },
  ...DISTRICTS.map((value) => ({ value, label: value })),
]

const TAX_FILTERS = [
  { value: 'all', label: 'All payment states' },
  { value: 'GREEN', label: 'Paid' },
  { value: 'RED', label: 'Unpaid / Part-paid' },
  { value: 'GRAY', label: 'Tax not assigned' },
]

const STATUS_FILTERS = [
  { value: 'all', label: 'All status' },
  { value: 'active', label: 'Active' },
  { value: 'suspended', label: 'Suspended' },
]

function categoryLabel(value: string) {
  return VEHICLE_CATEGORY_LABELS[value as keyof typeof VEHICLE_CATEGORY_LABELS] ?? value
}

function StatCard({
  label,
  value,
  icon: Icon,
  tone,
}: {
  label: string
  value: number
  icon: typeof Car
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
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/80 text-current">
          <Icon className="h-[18px] w-[18px]" strokeWidth={1.85} />
        </span>
      </div>
    </article>
  )
}

const CATEGORY_FILTERS = [
  { value: 'all', label: 'All categories' },
  ...VEHICLE_CATEGORIES.map((value) => ({
    value,
    label: VEHICLE_CATEGORY_LABELS[value],
  })),
]

function TaxPill({ status }: { status?: string }) {
  if (status === 'GREEN') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#15803d]">
        <span className="h-1.5 w-1.5 rounded-full bg-[#22c55e]" />
        Paid
      </span>
    )
  }
  if (status === 'RED') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#e11d48]">
        <span className="h-1.5 w-1.5 rounded-full bg-[#e11d48]" />
        Unpaid / part-paid
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#64748b]">
      <span className="h-1.5 w-1.5 rounded-full bg-[#94a3b8]" />
      Tax not assigned
    </span>
  )
}

function OwnerAvatar({ id }: { id: string }) {
  const { token } = useApi()
  const [src, setSrc] = useState<string | null>(null)

  useEffect(() => {
    if (!token) return
    let objectUrl: string | null = null
    let cancelled = false
    fetch(`${API}/vehicles/${id}/owner-avatar`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((response) => (response.ok ? response.blob() : null))
      .then((blob) => {
        if (!blob || cancelled) return
        objectUrl = URL.createObjectURL(blob)
        setSrc(objectUrl)
      })
      .catch(() => {
        if (!cancelled) setSrc(null)
      })
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [id, token])

  if (!src) {
    return (
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#F1F5F9] text-[#94a3b8]">
        <User className="h-4 w-4" strokeWidth={1.75} />
      </span>
    )
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="" className="h-8 w-8 shrink-0 rounded-full bg-[#F1F5F9] object-cover" />
}

function VehicleThumb({ id, hasImage }: { id: string; hasImage?: boolean }) {
  const { token } = useApi()
  const [src, setSrc] = useState<string | null>(null)

  useEffect(() => {
    if (!hasImage || !token) {
      setSrc(null)
      return
    }
    let objectUrl: string | null = null
    let cancelled = false
    fetch(`${API}/vehicles/${id}/photo`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((response) => (response.ok ? response.blob() : null))
      .then((blob) => {
        if (!blob || cancelled) return
        objectUrl = URL.createObjectURL(blob)
        setSrc(objectUrl)
      })
      .catch(() => {
        if (!cancelled) setSrc(null)
      })
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [id, hasImage, token])

  if (!hasImage || !src) {
    return (
      <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#F1F5F9] text-[#94a3b8]">
        <Car className="h-4 w-4" strokeWidth={1.75} />
      </span>
    )
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" className="h-11 w-11 rounded-xl object-cover ring-1 ring-[#e2e8f0]" />
  )
}

const SKELETON_COLUMNS: SkeletonColumn[] = [
  { label: 'Vehicle', kind: 'media' },
  { label: 'Owner', kind: 'stack' },
  { label: 'Category', kind: 'pill' },
  { label: 'District', kind: 'text' },
  { label: 'Tax', kind: 'status' },
  { label: 'Status', kind: 'status' },
  { label: 'Actions', kind: 'actions', actions: 3 },
]

function SkeletonVehicles() {
  const { t } = useI18n()
  return (
    <PageSkeleton
      title={t('nav.vehicles')}
      description="Registry for Mogadishu plates — tax stays separate. Detections never establish a violation."
      action
      stats={4}
      filters={4}
      columns={SKELETON_COLUMNS}
    />
  )
}

const emptyForm = {
  plate: '',
  category: 'car' as string,
  district: (DISTRICTS[0] ?? 'Hodan') as string,
  ownerName: '',
  phone: '',
}

export default function VehiclesPage() {
  const { api, token } = useApi()
  const { t } = useI18n()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const editFileInputRef = useRef<HTMLInputElement>(null)
  const [rows, setRows] = useState<VehicleRow[]>([])
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [districtFilter, setDistrictFilter] = useState('all')
  const [taxFilter, setTaxFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')

  const [createOpen, setCreateOpen] = useState(false)
  const [createStep, setCreateStep] = useState(1)
  const [pending, setPending] = useState(false)
  const { user: authUser } = useAuth()
  const canAssignTax = Boolean(authUser && hasPermission(authUser.role, 'tax:write'))
  const [taxOn, setTaxOn] = useState(false)
  const [tax, setTax] = useState({ amount: '', period: String(new Date().getFullYear()), dueAt: '' })
  const [form, setForm] = useState(emptyForm)
  const [imageFile, setImageFile] = useState<File | null>(null)
  const [imagePreview, setImagePreview] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [editStep, setEditStep] = useState(1)
  const [selected, setSelected] = useState<VehicleRow | null>(null)
  const [confirmAction, setConfirmAction] = useState<'suspend' | 'activate' | null>(null)
  const [editForm, setEditForm] = useState({
    plate: '',
    category: 'car',
    district: (DISTRICTS[0] ?? 'Hodan') as string,
    ownerName: '',
    phone: '',
    taxStatus: 'GRAY',
  })
  const [editImageFile, setEditImageFile] = useState<File | null>(null)
  const [editImagePreview, setEditImagePreview] = useState<string | null>(null)
  const [editDragOver, setEditDragOver] = useState(false)
  const [editExistingPhoto, setEditExistingPhoto] = useState<string | null>(null)

  async function load() {
    setLoading(true)
    try {
      const params = new URLSearchParams()
      if (categoryFilter !== 'all') params.set('category', categoryFilter)
      if (districtFilter !== 'all') params.set('district', districtFilter)
      const qs = params.toString()
      const body = await api<{ vehicles: VehicleRow[] }>(`/vehicles${qs ? `?${qs}` : ''}`)
      setRows(body.vehicles)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load vehicles')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, categoryFilter, districtFilter])

  useEffect(() => {
    return () => {
      if (imagePreview) URL.revokeObjectURL(imagePreview)
    }
  }, [imagePreview])

  useEffect(() => {
    return () => {
      if (editImagePreview) URL.revokeObjectURL(editImagePreview)
      if (editExistingPhoto) URL.revokeObjectURL(editExistingPhoto)
    }
  }, [editImagePreview, editExistingPhoto])

  const stats = useMemo(() => {
    const active = rows.filter((row) => row.status !== 'suspended').length
    const taxRed = rows.filter((row) => row.taxStatus === 'RED').length
    const withPhoto = rows.filter((row) => row.hasImage).length
    return { total: rows.length, active, taxRed, withPhoto }
  }, [rows])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return rows.filter((row) => {
      if (taxFilter !== 'all' && row.taxStatus !== taxFilter) return false
      if (statusFilter === 'active' && row.status === 'suspended') return false
      if (statusFilter === 'suspended' && row.status !== 'suspended') return false
      if (!q) return true
      const hay = [
        row.plate?.raw,
        row.category,
        categoryLabel(row.category),
        row.district,
        row.owner?.name,
        row.owner?.phone,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return hay.includes(q)
    })
  }, [rows, query, taxFilter, statusFilter])

  function clearImage() {
    if (imagePreview) URL.revokeObjectURL(imagePreview)
    setImageFile(null)
    setImagePreview(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  function clearEditImage() {
    if (editImagePreview) URL.revokeObjectURL(editImagePreview)
    setEditImageFile(null)
    setEditImagePreview(null)
    if (editFileInputRef.current) editFileInputRef.current.value = ''
  }

  function acceptImage(file: File | undefined | null) {
    if (!file) return
    if (!file.type.startsWith('image/')) {
      toast.error('Choose an image file')
      return
    }
    if (file.size > 8 * 1024 * 1024) {
      toast.error('Image must be under 8MB')
      return
    }
    if (imagePreview) URL.revokeObjectURL(imagePreview)
    setImageFile(file)
    setImagePreview(URL.createObjectURL(file))
  }

  function acceptEditImage(file: File | undefined | null) {
    if (!file) return
    if (!file.type.startsWith('image/')) {
      toast.error('Choose an image file')
      return
    }
    if (file.size > 8 * 1024 * 1024) {
      toast.error('Image must be under 8MB')
      return
    }
    if (editImagePreview) URL.revokeObjectURL(editImagePreview)
    setEditImageFile(file)
    setEditImagePreview(URL.createObjectURL(file))
  }

  function openCreate() {
    clearImage()
    setForm(emptyForm)
    setCreateStep(1)
    setCreateOpen(true)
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
      if (!form.plate.trim()) {
        toast.error('Enter a plate number')
        return
      }
      setCreateStep(2)
      return
    }
    if (createStep === 2) {
      if (!form.ownerName.trim()) {
        toast.error('Enter the national owner name')
        return
      }
      setCreateStep(3)
      return
    }
    if (createStep === 3) {
      setCreateStep(4)
    }
  }

  async function submitCreate() {
    setPending(true)
    try {
      const plate = form.plate.trim().toUpperCase()
      const ownerName = form.ownerName.trim()
      const phone = form.phone.trim()
      if (!plate) {
        toast.error('Plate is required')
        setCreateStep(1)
        return
      }
      if (ownerName.length < 2) {
        toast.error('Owner name is required')
        setCreateStep(2)
        return
      }
      const taxAmount = Number(tax.amount)
      if (canAssignTax && taxOn && (!(taxAmount > 0) || !tax.dueAt || tax.period.trim().length < 2)) {
        toast.error('To assign tax, enter an amount above 0, a period and a due date')
        return
      }

      let created: { id?: string } | null = null

      if (imageFile) {
        const data = new FormData()
        data.append('plate', plate)
        data.append('category', form.category)
        data.append('district', form.district)
        data.append('ownerName', ownerName)
        if (phone) data.append('phone', phone)
        data.append('source', 'simulated')
        data.append('image', imageFile)
        created = await api<{ id?: string }>('/vehicles', { method: 'POST', body: data })
      } else {
        created = await api<{ id?: string }>('/vehicles', {
          method: 'POST',
          body: JSON.stringify({
            plate,
            category: form.category,
            district: form.district,
            owner: {
              name: ownerName,
              phone: phone || undefined,
              district: form.district,
            },
            source: 'simulated',
          }),
        })
      }
      if (canAssignTax && taxOn && created?.id) {
        try {
          await api('/tax/assessments', {
            method: 'POST',
            body: JSON.stringify({ vehicleId: created.id, amount: taxAmount, period: tax.period.trim(), dueAt: new Date(`${tax.dueAt}T00:00:00Z`).toISOString(), source: 'simulated' }),
          })
          toast.success('Vehicle registered and tax assigned')
        } catch (err) {
          toast.error(`Vehicle registered, but tax was not assigned: ${err instanceof Error ? err.message : 'request failed'}`)
        }
      } else {
        toast.success('Vehicle registered')
      }
      setTaxOn(false)
      setTax({ amount: '', period: String(new Date().getFullYear()), dueAt: '' })
      setCreateOpen(false)
      setCreateStep(1)
      setForm(emptyForm)
      clearImage()
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not register vehicle')
    } finally {
      setPending(false)
    }
  }

  function askSuspend(row: VehicleRow) {
    setSelected(row)
    setConfirmAction('suspend')
    setConfirmOpen(true)
  }

  function askActivate(row: VehicleRow) {
    setSelected(row)
    setConfirmAction('activate')
    setConfirmOpen(true)
  }

  function openEdit(row: VehicleRow) {
    setSelected(row)
    setEditStep(1)
    setEditForm({
      plate: row.plate.raw,
      category: row.category || 'car',
      district: row.district || DISTRICTS[0] || 'Hodan',
      ownerName: row.owner?.name || '',
      phone: row.owner?.phone || '',
      taxStatus: row.taxStatus === 'GREEN' || row.taxStatus === 'RED' ? row.taxStatus : 'GRAY',
    })
    clearEditImage()
    if (editExistingPhoto) {
      URL.revokeObjectURL(editExistingPhoto)
      setEditExistingPhoto(null)
    }
    setEditOpen(true)
    if (row.hasImage && token) {
      fetch(`${API}/vehicles/${row.id}/photo`, { headers: { Authorization: `Bearer ${token}` } })
        .then((response) => (response.ok ? response.blob() : null))
        .then((blob) => {
          if (!blob) return
          setEditExistingPhoto(URL.createObjectURL(blob))
        })
        .catch(() => undefined)
    }
  }

  function editBack() {
    if (editStep <= 1) {
      setEditOpen(false)
      return
    }
    setEditStep((step) => step - 1)
  }

  function editContinue() {
    if (editStep === 1) {
      if (!editForm.plate.trim()) {
        toast.error('Enter a plate number')
        return
      }
      setEditStep(2)
      return
    }
    if (editStep === 2) {
      if (editForm.ownerName.trim().length < 2) {
        toast.error('Enter the owner name')
        return
      }
      setEditStep(3)
      return
    }
    if (editStep === 3) {
      setEditStep(4)
    }
  }

  async function submitEdit(opts?: { skipNewPhoto?: boolean }) {
    if (!selected) return
    setPending(true)
    try {
      const plate = editForm.plate.trim().toUpperCase()
      const ownerName = editForm.ownerName.trim()
      const phone = editForm.phone.trim()
      const nextImage = opts?.skipNewPhoto ? null : editImageFile
      if (nextImage) {
        const data = new FormData()
        data.append('plate', plate)
        data.append('category', editForm.category)
        data.append('district', editForm.district)
        data.append('ownerName', ownerName)
        if (phone) data.append('phone', phone)
        data.append(
          'owner',
          JSON.stringify({
            name: ownerName,
            phone: phone || undefined,
            district: editForm.district,
          }),
        )
        data.append('image', nextImage)
        await api(`/vehicles/${selected.id}`, { method: 'PATCH', body: data })
      } else {
        await api(`/vehicles/${selected.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            plate,
            category: editForm.category,
            district: editForm.district,
            owner: {
              name: ownerName,
              phone: phone || undefined,
              district: editForm.district,
            },
          }),
        })
      }
      toast.success('Vehicle updated')
      setEditOpen(false)
      setEditStep(1)
      setSelected(null)
      clearEditImage()
      if (editExistingPhoto) {
        URL.revokeObjectURL(editExistingPhoto)
        setEditExistingPhoto(null)
      }
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Update failed')
    } finally {
      setPending(false)
    }
  }

  async function confirmStatus() {
    if (!selected || !confirmAction) return
    setPending(true)
    try {
      await api(`/vehicles/${selected.id}/${confirmAction}`, {
        method: 'POST',
        body: JSON.stringify({ reason: `${confirmAction} from registry list` }),
      })
      toast.success(confirmAction === 'suspend' ? 'Vehicle suspended' : 'Vehicle activated')
      setConfirmOpen(false)
      setSelected(null)
      setConfirmAction(null)
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Action failed')
    } finally {
      setPending(false)
    }
  }

  if (loading) return <SkeletonVehicles />

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-serif text-[40px] font-semibold leading-none tracking-tight text-[#0f172a]">
            {t('nav.vehicles')}
          </h1>
          <p className="mt-3 max-w-xl text-[15px] text-[#64748b]">
            Registry for Mogadishu plates — tax stays separate. Detections never establish a violation.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex h-10 items-center gap-2 rounded-[10px] bg-[#111828] px-4 text-sm font-semibold text-white transition hover:bg-[#1a2233]"
        >
          <Plus className="h-4 w-4" strokeWidth={2} />
          Create vehicle
        </button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Total vehicles" value={stats.total} icon={Car} tone="white" />
        <StatCard label="Active" value={stats.active} icon={CheckCircle2} tone="green" />
        <StatCard label="Unpaid / Part-paid" value={stats.taxRed} icon={ShieldAlert} tone="rose" />
        <StatCard label="With photo" value={stats.withPhoto} icon={ImagePlus} tone="blue" />
      </div>

      <div className="rounded-2xl border border-[#e2e8f0] bg-white p-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94a3b8]" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search plate, owner, phone…"
              className="h-10 w-full rounded-xl border border-[#e2e8f0] bg-[#F8FAFC] pl-9 pr-3 text-sm text-[#0f172a] outline-none transition placeholder:text-[#94a3b8] focus:border-[#cbd5e1] focus:bg-white"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <FancySelect
              value={categoryFilter}
              onValueChange={setCategoryFilter}
              options={CATEGORY_FILTERS}
              className="w-[170px]"
            />
            <FancySelect
              value={districtFilter}
              onValueChange={setDistrictFilter}
              options={DISTRICT_FILTERS}
              className="w-[160px]"
            />
            <FancySelect
              value={taxFilter}
              onValueChange={setTaxFilter}
              options={TAX_FILTERS}
              className="w-[140px]"
            />
            <FancySelect
              value={statusFilter}
              onValueChange={setStatusFilter}
              options={STATUS_FILTERS}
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
                <th className="px-4 py-3">Vehicle</th>
                <th className="px-4 py-3">Owner</th>
                <th className="px-4 py-3">Category</th>
                <th className="px-4 py-3">District</th>
                <th className="px-4 py-3">Tax payment</th>
                <th className="px-4 py-3">Registration</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-12 text-center text-[#94a3b8]">
                    No vehicles match these filters.
                  </td>
                </tr>
              ) : (
                filtered.map((row) => (
                  <tr key={row.id} className="border-b border-[#f1f5f9] last:border-0 hover:bg-[#F8FAFC]/70">
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-3">
                        <VehicleThumb id={row.id} hasImage={row.hasImage} />
                        <div className="min-w-0">
                          <Link
                            href={`/vehicles/${row.id}`}
                            className="font-semibold tracking-[0.12em] text-[#0f172a] transition hover:opacity-70"
                          >
                            {row.plate.raw}
                          </Link>
                          {row.source ? (
                            <div className="mt-0.5 text-[11px] uppercase tracking-[0.08em] text-[#94a3b8]">
                              {row.source}
                            </div>
                          ) : null}
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <OwnerAvatar id={row.id} />
                        <div className="min-w-0">
                          <div className="truncate font-medium text-[#0f172a]">{row.owner?.name || '—'}</div>
                          <div className="truncate text-xs text-[#64748b]">{row.owner?.phone || '—'}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <span className="inline-flex rounded-full bg-[#F1F5F9] px-2.5 py-1 text-xs font-medium text-[#334155]">
                        {categoryLabel(row.category)}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-[#64748b]">{row.district}</td>
                    <td className="px-4 py-3.5">
                      <TaxPill status={row.taxStatus} />
                    </td>
                    <td className="px-4 py-3.5">
                      {row.status === 'suspended' ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#b45309]">
                          <span className="h-1.5 w-1.5 rounded-full bg-[#f59e0b]" />
                          Suspended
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
                        <Link
                          href={`/vehicles/${row.id}`}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#e2e8f0] bg-white text-[#0f172a] transition hover:bg-[#F8FAFC]"
                          aria-label="View"
                          title="View"
                        >
                          <Eye className="h-3.5 w-3.5" strokeWidth={1.85} />
                        </Link>
                        <button
                          type="button"
                          onClick={() => openEdit(row)}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#e2e8f0] bg-white text-[#0f172a] transition hover:bg-[#F8FAFC]"
                          aria-label="Edit"
                          title="Edit"
                        >
                          <Pencil className="h-3.5 w-3.5" strokeWidth={1.85} />
                        </button>
                        {row.status === 'suspended' ? (
                          <button
                            type="button"
                            onClick={() => askActivate(row)}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#dcfce7] bg-[#f0fdf4] text-[#15803d] transition hover:bg-[#dcfce7]"
                            aria-label="Activate"
                            title="Activate"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.85} />
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => askSuspend(row)}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#fef3c7] bg-[#fffbeb] text-[#b45309] transition hover:bg-[#fef3c7]"
                            aria-label="Suspend"
                            title="Suspend"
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
            Showing {filtered.length} of {rows.length}
          </span>
        </div>
      </div>

      <Modal
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open)
          if (!open) {
            setCreateStep(1)
            clearImage()
          }
        }}
        title="Create vehicle"
        bare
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
                  clearImage()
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
                Plate & category
              </h2>
              <p className="mt-2 text-[14px] leading-relaxed text-[#9ca3af]">
                Any plate text is fine — it always saves in capitals.
              </p>
              <div className="mt-5 border-t border-[#EFEFEF]" />
              <div className="mt-4 space-y-3.5">
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium text-[#52525b]">Plate</span>
                  <input
                    value={form.plate}
                    onChange={(event) =>
                      setForm({ ...form, plate: event.target.value.toUpperCase() })
                    }
                    className="h-12 w-full rounded-[12px] border border-[#E8E8E8] bg-white px-3.5 text-[15px] uppercase tracking-[0.14em] text-[#0a0a0a] outline-none transition placeholder:normal-case placeholder:tracking-normal placeholder:text-[#b0b0b0] focus:border-[#111827]"
                    placeholder="Plate number"
                    autoFocus
                    autoCapitalize="characters"
                    spellCheck={false}
                  />
                </label>
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium text-[#52525b]">Category</span>
                  <FancySelect
                    value={form.category}
                    onValueChange={(value) => setForm({ ...form, category: value })}
                    options={VEHICLE_CATEGORIES.map((value) => ({
                      value,
                      label: VEHICLE_CATEGORY_LABELS[value],
                    }))}
                    triggerClassName="h-12 rounded-[12px] border-[#E8E8E8] text-[15px]"
                  />
                </label>
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium text-[#52525b]">District</span>
                  <FancySelect
                    value={form.district}
                    onValueChange={(value) => setForm({ ...form, district: value })}
                    options={DISTRICTS.map((value) => ({ value, label: value }))}
                    triggerClassName="h-12 rounded-[12px] border-[#E8E8E8] text-[15px]"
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

          {createStep === 2 ? (
            <>
              <h2 className="text-[26px] font-semibold leading-tight tracking-tight text-[#0a0a0a]">
                National owner
              </h2>
              <p className="mt-2 text-[14px] leading-relaxed text-[#9ca3af]">
                Registered owner name and contact phone.
              </p>
              <div className="mt-5 border-t border-[#EFEFEF]" />
              <div className="mt-4 space-y-3.5">
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium text-[#52525b]">Owner name</span>
                  <input
                    value={form.ownerName}
                    onChange={(event) => setForm({ ...form, ownerName: event.target.value })}
                    className="h-12 w-full rounded-[12px] border border-[#E8E8E8] bg-white px-3.5 text-[15px] text-[#0a0a0a] outline-none transition placeholder:text-[#b0b0b0] focus:border-[#111827]"
                    placeholder="Full national name"
                    autoFocus
                  />
                </label>
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium text-[#52525b]">Phone</span>
                  <input
                    value={form.phone}
                    onChange={(event) => setForm({ ...form, phone: event.target.value })}
                    className="h-12 w-full rounded-[12px] border border-[#E8E8E8] bg-white px-3.5 text-[15px] text-[#0a0a0a] outline-none transition placeholder:text-[#b0b0b0] focus:border-[#111827]"
                    placeholder="+252 61 …"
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
                Vehicle photo
              </h2>
              <p className="mt-2 text-[14px] leading-relaxed text-[#9ca3af]">
                Optional — drag a photo or click to upload.
              </p>
              <div className="mt-5 border-t border-[#EFEFEF]" />
              <div className="mt-4">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(event) => acceptImage(event.target.files?.[0])}
                />
                {imagePreview ? (
                  <div className="relative overflow-hidden rounded-[16px] border border-[#E8E8E8] bg-[#FAFAFA]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={imagePreview} alt="Vehicle preview" className="h-48 w-full object-cover" />
                    <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-black/55 to-transparent px-3 pb-3 pt-10">
                      <span className="truncate text-[12px] font-medium text-white">
                        {imageFile?.name}
                      </span>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="rounded-full bg-white/95 px-3 py-1.5 text-[12px] font-semibold text-[#111827]"
                        >
                          Replace
                        </button>
                        <button
                          type="button"
                          onClick={clearImage}
                          className="flex h-8 w-8 items-center justify-center rounded-full bg-white/95 text-[#111827]"
                          aria-label="Remove photo"
                        >
                          <X className="h-3.5 w-3.5" strokeWidth={2} />
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    onDragEnter={(event) => {
                      event.preventDefault()
                      setDragOver(true)
                    }}
                    onDragOver={(event) => {
                      event.preventDefault()
                      setDragOver(true)
                    }}
                    onDragLeave={(event) => {
                      event.preventDefault()
                      setDragOver(false)
                    }}
                    onDrop={(event) => {
                      event.preventDefault()
                      setDragOver(false)
                      acceptImage(event.dataTransfer.files?.[0])
                    }}
                    className={`flex w-full flex-col items-center justify-center rounded-[16px] border border-dashed px-4 py-10 text-center transition ${
                      dragOver
                        ? 'border-[#111827] bg-[#F4F4F5]'
                        : 'border-[#D4D4D8] bg-[#FAFAFA] hover:border-[#A1A1AA] hover:bg-[#F4F4F5]'
                    }`}
                  >
                    <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-[#111827] shadow-sm ring-1 ring-[#E8E8E8]">
                      <Upload className="h-5 w-5" strokeWidth={1.75} />
                    </span>
                    <span className="mt-4 text-[15px] font-semibold text-[#0a0a0a]">
                      Drop car photo here
                    </span>
                    <span className="mt-1 text-[13px] text-[#9ca3af]">JPG, PNG, or WEBP · up to 8MB</span>
                    <span className="mt-4 inline-flex h-9 items-center rounded-full bg-[#111827] px-4 text-[13px] font-semibold text-white">
                      Browse files
                    </span>
                  </button>
                )}
              </div>
              <div className="mt-6 flex gap-2">
                <button
                  type="button"
                  onClick={createContinue}
                  className="flex h-12 flex-1 items-center justify-center rounded-full border border-[#E8E8E8] text-[15px] font-semibold text-[#52525b] transition hover:bg-[#F4F4F5]"
                >
                  Skip
                </button>
                <button
                  type="button"
                  onClick={createContinue}
                  className="flex h-12 flex-[1.4] items-center justify-center rounded-full bg-[#111827] text-[15px] font-semibold text-white transition hover:bg-black"
                >
                  Continue
                </button>
              </div>
            </>
          ) : null}

          {createStep === 4 ? (
            <>
              <h2 className="text-[26px] font-semibold leading-tight tracking-tight text-[#0a0a0a]">
                Confirm registration
              </h2>
              <p className="mt-2 text-[14px] leading-relaxed text-[#9ca3af]">
                Review details before writing to the registry.
              </p>
              <div className="mt-5 border-t border-[#EFEFEF]" />
              {imagePreview ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={imagePreview}
                  alt=""
                  className="mt-4 h-28 w-full rounded-[14px] object-cover ring-1 ring-[#E8E8E8]"
                />
              ) : null}
              {canAssignTax ? (
                <div className="mt-4 rounded-[14px] border border-[#E8E8E8] p-3">
                  <label className="flex items-center gap-2 text-sm font-medium text-[#0a0a0a]">
                    <input type="checkbox" checked={taxOn} onChange={(e) => setTaxOn(e.target.checked)} />
                    Assign tax now (optional)
                  </label>
                  {taxOn ? (
                    <div className="mt-3 grid grid-cols-3 gap-2">
                      <label className="text-xs text-[#6b7280]">Amount<input type="number" min="0" step="any" value={tax.amount} onChange={(e) => setTax({ ...tax, amount: e.target.value })} className="mt-1 h-9 w-full rounded-lg border border-[#d4d4d8] px-2 text-sm text-[#0a0a0a]" /></label>
                      <label className="text-xs text-[#6b7280]">Period<input value={tax.period} onChange={(e) => setTax({ ...tax, period: e.target.value })} className="mt-1 h-9 w-full rounded-lg border border-[#d4d4d8] px-2 text-sm text-[#0a0a0a]" /></label>
                      <label className="text-xs text-[#6b7280]">Due date<input type="date" value={tax.dueAt} onChange={(e) => setTax({ ...tax, dueAt: e.target.value })} className="mt-1 h-9 w-full rounded-lg border border-[#d4d4d8] px-2 text-sm text-[#0a0a0a]" /></label>
                    </div>
                  ) : (
                    <p className="mt-1 text-xs text-[#9ca3af]">Leave unchecked to register the vehicle without tax.</p>
                  )}
                </div>
              ) : null}
              <dl className="mt-4 space-y-3 text-sm">
                {[
                  ['Plate', form.plate],
                  ['Category', categoryLabel(form.category)],
                  ['District', form.district],
                  ['Owner', form.ownerName],
                  ['Phone', form.phone || '—'],
                  ['Photo', imageFile ? imageFile.name : 'None'],
                ].map(([label, value]) => (
                  <div key={label} className="flex items-start justify-between gap-4">
                    <dt className="text-[#9ca3af]">{label}</dt>
                    <dd className="max-w-[60%] truncate text-right font-medium text-[#0a0a0a]">{value}</dd>
                  </div>
                ))}
              </dl>
              <button
                type="button"
                disabled={pending}
                onClick={submitCreate}
                className="mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#111827] text-[15px] font-semibold text-white transition hover:bg-black disabled:opacity-60"
              >
                {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                Register vehicle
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
            setSelected(null)
            clearEditImage()
            if (editExistingPhoto) {
              URL.revokeObjectURL(editExistingPhoto)
              setEditExistingPhoto(null)
            }
          }
        }}
        title="Edit vehicle"
        bare
      >
        <div className="flex flex-col bg-white px-6 pb-6 pt-5">
          <div className="mb-5 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={editBack}
              className="text-[13px] font-medium text-[#9ca3af] transition hover:text-[#111827]"
            >
              ← Back
            </button>
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-1.5">
                {Array.from({ length: EDIT_STEPS }).map((_, index) => {
                  const step = index + 1
                  const active = step === editStep
                  const done = step < editStep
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
                  setEditOpen(false)
                  setEditStep(1)
                }}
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
                Plate & category
              </h2>
              <p className="mt-2 text-[14px] leading-relaxed text-[#9ca3af]">
                Update the plate and road class for this registry record.
              </p>
              <div className="mt-5 border-t border-[#EFEFEF]" />
              <div className="mt-4 space-y-3.5">
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium text-[#52525b]">Plate</span>
                  <input
                    value={editForm.plate}
                    onChange={(event) =>
                      setEditForm({ ...editForm, plate: event.target.value.toUpperCase() })
                    }
                    className="h-12 w-full rounded-[12px] border border-[#E8E8E8] bg-white px-3.5 text-[15px] uppercase tracking-[0.14em] text-[#0a0a0a] outline-none transition placeholder:normal-case placeholder:tracking-normal placeholder:text-[#b0b0b0] focus:border-[#111827]"
                    autoFocus
                    spellCheck={false}
                  />
                </label>
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium text-[#52525b]">Category</span>
                  <FancySelect
                    value={editForm.category}
                    onValueChange={(value) => setEditForm({ ...editForm, category: value })}
                    options={VEHICLE_CATEGORIES.map((value) => ({
                      value,
                      label: VEHICLE_CATEGORY_LABELS[value],
                    }))}
                    triggerClassName="h-12 rounded-[12px] border-[#E8E8E8] text-[15px]"
                  />
                </label>
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium text-[#52525b]">District</span>
                  <FancySelect
                    value={editForm.district}
                    onValueChange={(value) => setEditForm({ ...editForm, district: value })}
                    options={DISTRICTS.map((value) => ({ value, label: value }))}
                    triggerClassName="h-12 rounded-[12px] border-[#E8E8E8] text-[15px]"
                  />
                </label>
              </div>
              <button
                type="button"
                onClick={editContinue}
                className="mt-6 flex h-12 w-full items-center justify-center rounded-full bg-[#111827] text-[15px] font-semibold text-white transition hover:bg-black"
              >
                Continue
              </button>
            </>
          ) : null}

          {editStep === 2 ? (
            <>
              <h2 className="text-[26px] font-semibold leading-tight tracking-tight text-[#0a0a0a]">
                National owner
              </h2>
              <p className="mt-2 text-[14px] leading-relaxed text-[#9ca3af]">
                Registered owner name and contact phone.
              </p>
              <div className="mt-5 border-t border-[#EFEFEF]" />
              <div className="mt-4 space-y-3.5">
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium text-[#52525b]">Owner name</span>
                  <input
                    value={editForm.ownerName}
                    onChange={(event) => setEditForm({ ...editForm, ownerName: event.target.value })}
                    className="h-12 w-full rounded-[12px] border border-[#E8E8E8] bg-white px-3.5 text-[15px] text-[#0a0a0a] outline-none transition placeholder:text-[#b0b0b0] focus:border-[#111827]"
                    autoFocus
                  />
                </label>
                <label className="block space-y-1.5 text-sm">
                  <span className="font-medium text-[#52525b]">Phone</span>
                  <input
                    value={editForm.phone}
                    onChange={(event) => setEditForm({ ...editForm, phone: event.target.value })}
                    className="h-12 w-full rounded-[12px] border border-[#E8E8E8] bg-white px-3.5 text-[15px] text-[#0a0a0a] outline-none transition placeholder:text-[#b0b0b0] focus:border-[#111827]"
                  />
                </label>
              </div>
              <button
                type="button"
                onClick={editContinue}
                className="mt-6 flex h-12 w-full items-center justify-center rounded-full bg-[#111827] text-[15px] font-semibold text-white transition hover:bg-black"
              >
                Continue
              </button>
            </>
          ) : null}

          {editStep === 3 ? (
            <>
              <h2 className="text-[26px] font-semibold leading-tight tracking-tight text-[#0a0a0a]">
                Tax status
              </h2>
              <p className="mt-2 text-[14px] leading-relaxed text-[#9ca3af]">
                Payment status is derived from tax records and stays separate from licence.
              </p>
              <div className="mt-5 border-t border-[#EFEFEF]" />
              <div className="mt-4 rounded-[14px] border border-[#E8E8E8] bg-[#F8FAFC] p-4 text-[14px] leading-relaxed text-[#334155]">
                <p className="font-semibold text-[#0B1F3A]">Tax records are not edited here</p>
                <p className="mt-1">
                  Payment status comes from assessments and verified payments. A vehicle edit can no longer overwrite it. Use the Tax page to record or verify payments.
                </p>
                <p className="mt-2 text-[13px] text-[#64748b]">
                  Current payment status: <strong>{selected?.taxSummary?.paymentStatus ? String(selected.taxSummary.paymentStatus).replace(/_/g, ' ') : 'unknown'}</strong>. Licence expiry is separate.
                </p>
              </div>
              <button
                type="button"
                onClick={editContinue}
                className="mt-6 flex h-12 w-full items-center justify-center rounded-full bg-[#111827] text-[15px] font-semibold text-white transition hover:bg-black"
              >
                Continue
              </button>
            </>
          ) : null}

          {editStep === 4 ? (
            <>
              <h2 className="text-[26px] font-semibold leading-tight tracking-tight text-[#0a0a0a]">
                Vehicle photo
              </h2>
              <p className="mt-2 text-[14px] leading-relaxed text-[#9ca3af]">
                Add or replace the registry photo for this vehicle.
              </p>
              <div className="mt-5 border-t border-[#EFEFEF]" />
              <div className="mt-4">
                <input
                  ref={editFileInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(event) => acceptEditImage(event.target.files?.[0])}
                />
                {editImagePreview || editExistingPhoto ? (
                  <div className="relative overflow-hidden rounded-[16px] border border-[#E8E8E8] bg-[#FAFAFA]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={editImagePreview || editExistingPhoto || ''}
                      alt="Vehicle"
                      className="h-48 w-full object-cover"
                    />
                    <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-black/55 to-transparent px-3 pb-3 pt-10">
                      <span className="truncate text-[12px] font-medium text-white">
                        {editImageFile?.name || (editExistingPhoto ? 'Current photo' : 'Photo')}
                      </span>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => editFileInputRef.current?.click()}
                          className="rounded-full bg-white/95 px-3 py-1.5 text-[12px] font-semibold text-[#111827]"
                        >
                          Replace
                        </button>
                        {editImagePreview ? (
                          <button
                            type="button"
                            onClick={clearEditImage}
                            className="flex h-8 w-8 items-center justify-center rounded-full bg-white/95 text-[#111827]"
                            aria-label="Remove new photo"
                          >
                            <X className="h-3.5 w-3.5" strokeWidth={2} />
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => editFileInputRef.current?.click()}
                    onDragEnter={(event) => {
                      event.preventDefault()
                      setEditDragOver(true)
                    }}
                    onDragOver={(event) => {
                      event.preventDefault()
                      setEditDragOver(true)
                    }}
                    onDragLeave={(event) => {
                      event.preventDefault()
                      setEditDragOver(false)
                    }}
                    onDrop={(event) => {
                      event.preventDefault()
                      setEditDragOver(false)
                      acceptEditImage(event.dataTransfer.files?.[0])
                    }}
                    className={`flex w-full flex-col items-center justify-center rounded-[16px] border border-dashed px-4 py-10 text-center transition ${
                      editDragOver
                        ? 'border-[#111827] bg-[#F4F4F5]'
                        : 'border-[#D4D4D8] bg-[#FAFAFA] hover:border-[#A1A1AA] hover:bg-[#F4F4F5]'
                    }`}
                  >
                    <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-[#111827] shadow-sm ring-1 ring-[#E8E8E8]">
                      <Upload className="h-5 w-5" strokeWidth={1.75} />
                    </span>
                    <span className="mt-4 text-[15px] font-semibold text-[#0a0a0a]">
                      Drop car photo here
                    </span>
                    <span className="mt-1 text-[13px] text-[#9ca3af]">JPG, PNG, or WEBP · up to 8MB</span>
                    <span className="mt-4 inline-flex h-9 items-center rounded-full bg-[#111827] px-4 text-[13px] font-semibold text-white">
                      Browse files
                    </span>
                  </button>
                )}
              </div>
              <div className="mt-6 flex gap-2">
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => void submitEdit({ skipNewPhoto: true })}
                  className="flex h-12 flex-1 items-center justify-center rounded-full border border-[#E8E8E8] text-[15px] font-semibold text-[#52525b] transition hover:bg-[#F4F4F5] disabled:opacity-60"
                >
                  {editImageFile ? 'Skip new photo' : 'Keep current'}
                </button>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => void submitEdit()}
                  className="flex h-12 flex-[1.4] items-center justify-center gap-2 rounded-full bg-[#111827] text-[15px] font-semibold text-white transition hover:bg-black disabled:opacity-60"
                >
                  {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  Save changes
                </button>
              </div>
            </>
          ) : null}
        </div>
      </Modal>

      <Modal
        open={confirmOpen}
        onOpenChange={(open) => {
          setConfirmOpen(open)
          if (!open) {
            setSelected(null)
            setConfirmAction(null)
          }
        }}
        title={confirmAction === 'suspend' ? 'Suspend vehicle' : 'Activate vehicle'}
        bare
      >
        <div className="bg-white px-6 py-6">
          <div className="mb-4 flex justify-end">
            <button
              type="button"
              onClick={() => setConfirmOpen(false)}
              className="flex h-8 w-8 items-center justify-center rounded-full text-[#9ca3af] transition hover:bg-[#F4F4F5] hover:text-[#111827]"
              aria-label="Close"
            >
              <X className="h-4 w-4" strokeWidth={1.85} />
            </button>
          </div>
          <h2 className="text-[24px] font-semibold tracking-tight text-[#0a0a0a]">
            {confirmAction === 'suspend' ? 'Suspend this plate?' : 'Activate this plate?'}
          </h2>
          <p className="mt-2 text-[14px] text-[#9ca3af]">
            {selected?.plate.raw}
            {selected?.owner?.name ? ` · ${selected.owner.name}` : ''}
          </p>
          <button
            type="button"
            disabled={pending}
            onClick={confirmStatus}
            className="mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#111827] text-[15px] font-semibold text-white transition hover:bg-black disabled:opacity-60"
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Confirm
          </button>
        </div>
      </Modal>
    </div>
  )
}
