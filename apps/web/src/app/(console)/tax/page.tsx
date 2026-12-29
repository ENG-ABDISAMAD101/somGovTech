'use client'

import { useEffect, useMemo, useState } from 'react'
import {
  Car,
  CheckCircle2,
  CircleHelp,
  Receipt,
  Search,
  ShieldAlert,
} from 'lucide-react'
import { toast } from 'sonner'
import { summarizeAssessment } from '@somgov/shared'
import { FancySelect } from '@somgov/ui'
import { API, useApi } from '@/lib/auth'
import { useI18n } from '@/lib/i18n'
import { PageSkeleton, type SkeletonColumn } from '@/components/skeletons'
import { Chip, money, paymentTone } from '@/components/anpr-ui'
import { TaxDesk } from '@/components/tax-desk'

type Assessment = {
  id: string
  vehicleId: string
  amount: number
  dueAt: string
  period: string
  source?: string
}

type Payment = {
  id: string
  vehicleId?: string
  assessmentId: string
  amount: number
  verified?: boolean
}

type VehicleLite = {
  id: string
  plate?: { raw?: string }
  district?: string
  hasImage?: boolean
}

type TaxRow = {
  id: string
  vehicleId: string
  plate: string
  district: string
  period: string
  dueAt: string
  status: 'GREEN' | 'RED' | 'GRAY'
  hasImage?: boolean
  amount: number
  paid: number
  balance: number
  payment: string
  dueState: string
  pending: boolean
}

const STATUS_FILTERS = [
  { value: 'all', label: 'All payment status' },
  { value: 'paid_verified', label: 'Paid and verified' },
  { value: 'paid_unverified', label: 'Paid, verification pending' },
  { value: 'partially_paid', label: 'Partially paid' },
  { value: 'unpaid', label: 'Unpaid' },
  { value: 'overdue', label: 'Overdue' },
]

function StatCard({
  label,
  value,
  icon: Icon,
  tone,
}: {
  label: string
  value: number
  icon: typeof Receipt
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

const PAY_LABEL: Record<string, string> = { paid_verified: 'Paid and verified', paid_unverified: 'Paid, verification pending', partially_paid: 'Partially paid', unpaid: 'Unpaid' }
const DUE_LABEL: Record<string, string> = { settled: 'Settled', not_yet_due: 'Not yet due', overdue: 'Overdue', due_date_unknown: 'Due date unknown' }

function PaymentCell({ row }: { row: TaxRow }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      <Chip tone={paymentTone(row.payment)}>{PAY_LABEL[row.payment] ?? row.payment}</Chip>
      <Chip tone={row.dueState === 'overdue' ? 'red' : 'slate'}>{DUE_LABEL[row.dueState] ?? row.dueState}</Chip>
    </div>
  )
}

const SKELETON_COLUMNS: SkeletonColumn[] = [
  { label: 'Vehicle', kind: 'media' },
  { label: 'Period', kind: 'text' },
  { label: 'District', kind: 'text' },
  { label: 'Due', kind: 'text' },
  { label: 'Tax', kind: 'status' },
  { label: 'Actions', kind: 'actions', actions: 2 },
]

function SkeletonTax() {
  const { t } = useI18n()
  return (
    <PageSkeleton
      title={t('nav.tax')}
      description="Payment and deadline status from assessments and payments. Separate from licence."
      stats={4}
      filters={2}
      columns={SKELETON_COLUMNS}
    />
  )
}

function deriveStatus(amount: number, amountPaid: number, verifiedPaid: number): TaxRow['status'] {
  if (amount <= 0 && amountPaid <= 0) return 'GRAY'
  if (amountPaid + 0.001 < amount) return 'RED'
  if (verifiedPaid + 0.001 >= amount) return 'GREEN'
  return 'GRAY'
}

export default function TaxPage() {
  const { api } = useApi()
  const { t } = useI18n()
  const [rows, setRows] = useState<TaxRow[]>([])
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [periodFilter, setPeriodFilter] = useState('all')

  async function load(silent = false) {
    if (!silent) setLoading(true)
    try {
      const [assessBody, payBody, vehBody] = await Promise.all([
        api<{ assessments: Assessment[] }>('/tax/assessments'),
        api<{ payments: Payment[] }>('/tax/payments'),
        api<{ vehicles: VehicleLite[] }>('/vehicles').catch(() => ({ vehicles: [] as VehicleLite[] })),
      ])
      const vehicleMap = new Map(vehBody.vehicles.map((vehicle) => [vehicle.id, vehicle]))
      const payments = payBody.payments ?? []

      const nextRows: TaxRow[] = (assessBody.assessments ?? [])
        .filter((assessment) => vehicleMap.has(assessment.vehicleId))
        .map((assessment) => {
        const related = payments.filter((payment) => payment.assessmentId === assessment.id)
        const amountPaid = related.reduce((sum, payment) => sum + Number(payment.amount || 0), 0)
        const verifiedPaid = related
          .filter((payment) => payment.verified)
          .reduce((sum, payment) => sum + Number(payment.amount || 0), 0)
        const vehicle = vehicleMap.get(assessment.vehicleId)
        const sum = summarizeAssessment({ id: assessment.id, amount: Number(assessment.amount), amountPaid, verifiedAmount: verifiedPaid, dueAt: assessment.dueAt }, new Date())
        return {
          amount: Number(assessment.amount),
          paid: amountPaid,
          balance: sum.balance,
          payment: sum.paymentStatus,
          dueState: sum.dueState,
          pending: sum.pendingVerificationAmount > 0,
          id: assessment.id,
          vehicleId: assessment.vehicleId,
          plate: vehicle?.plate?.raw || '—',
          district: vehicle?.district || '—',
          period: assessment.period,
          dueAt: assessment.dueAt,
          status: deriveStatus(Number(assessment.amount), amountPaid, verifiedPaid),
          hasImage: Boolean(vehicle?.hasImage),
        }
      })
      setRows(nextRows)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load tax')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [api])

  const periodOptions = useMemo(() => {
    const periods = [...new Set(rows.map((row) => row.period).filter(Boolean))].sort()
    return [{ value: 'all', label: 'All periods' }, ...periods.map((period) => ({ value: period, label: period }))]
  }, [rows])

  const stats = useMemo(() => {
    const green = rows.filter((row) => row.payment === 'paid_verified').length
    const red = rows.filter((row) => row.payment === 'unpaid' || row.payment === 'partially_paid').length
    const gray = rows.filter((row) => row.payment === 'paid_unverified').length
    const overdue = rows.filter((row) => row.dueState === 'overdue').length
    return { total: rows.length, green, red, gray, overdue }
  }, [rows])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return rows.filter((row) => {
      if (statusFilter === 'overdue' ? row.dueState !== 'overdue' : statusFilter !== 'all' && row.payment !== statusFilter) return false
      if (periodFilter !== 'all' && row.period !== periodFilter) return false
      if (!q) return true
      const hay = [row.plate, row.district, row.period, row.vehicleId, row.payment].join(' ').toLowerCase()
      return hay.includes(q)
    })
  }, [rows, query, statusFilter, periodFilter])

  if (loading) return <SkeletonTax />

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-serif text-[40px] font-semibold leading-none tracking-tight text-[#0f172a]">
            {t('nav.tax')}
          </h1>
          <p className="mt-3 max-w-xl text-[15px] text-[#64748b]">
            Payment status and deadline status, shown separately. Paid does not mean legally valid, and unpaid does not mean expired. Licence expiry is separate.
          </p>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Assessments" value={stats.total} icon={Receipt} tone="white" />
        <StatCard label="Paid and verified" value={stats.green} icon={CheckCircle2} tone="green" />
        <StatCard label="Unpaid or part-paid" value={stats.red} icon={ShieldAlert} tone="rose" />
        <StatCard label="Awaiting verification" value={stats.gray} icon={CircleHelp} tone="amber" />
      </div>

      <TaxDesk onChanged={() => void load(true)} />

      <div className="rounded-2xl border border-[#e2e8f0] bg-white p-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94a3b8]" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search plate, district, period…"
              className="h-10 w-full rounded-xl border border-[#e2e8f0] bg-[#F8FAFC] pl-9 pr-3 text-sm text-[#0f172a] outline-none transition placeholder:text-[#94a3b8] focus:border-[#cbd5e1] focus:bg-white"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <FancySelect
              value={statusFilter}
              onValueChange={setStatusFilter}
              options={STATUS_FILTERS}
              className="w-[140px]"
            />
            <FancySelect
              value={periodFilter}
              onValueChange={setPeriodFilter}
              options={periodOptions}
              className="w-[150px]"
            />
          </div>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-[#e2e8f0] bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="border-b border-[#e2e8f0] bg-[#F8FAFC] text-[12px] font-semibold uppercase tracking-[0.06em] text-[#64748b]">
              <tr>
                <th className="px-4 py-3">Vehicle</th>
                <th className="px-4 py-3">Period</th>
                <th className="px-4 py-3">Due</th>
                <th className="px-4 py-3">Assessed</th>
                <th className="px-4 py-3">Paid</th>
                <th className="px-4 py-3">Outstanding</th>
                <th className="px-4 py-3">Payment and deadline</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-12 text-center text-[#94a3b8]">
                    No tax records match these filters.
                  </td>
                </tr>
              ) : (
                filtered.map((row) => (
                  <tr key={row.id} className="border-b border-[#f1f5f9] last:border-0 hover:bg-[#F8FAFC]/70">
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-3">
                        <VehicleThumb id={row.vehicleId} hasImage={row.hasImage} />
                        <div className="min-w-0">
                          <span className="inline-flex rounded-md border-2 border-[#0f172a] bg-white px-2 py-0.5 font-mono text-[13px] font-bold tracking-[0.14em] text-[#0f172a] shadow-[0_1px_0_#0f172a]">
                            {row.plate}
                          </span>
                          <span className="mt-1 block text-[11px] text-[#94a3b8]">{row.district}</span>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <span className="inline-flex rounded-full bg-[#F1F5F9] px-2.5 py-1 text-xs font-medium text-[#334155]">
                        {row.period}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-[#64748b]">{String(row.dueAt).slice(0, 10)}</td>
                    <td className="px-4 py-3.5 text-[#334155]">{money(row.amount)}</td>
                    <td className="px-4 py-3.5 text-[#334155]">{money(row.paid)}</td>
                    <td className={`px-4 py-3.5 font-medium ${row.balance > 0 ? 'text-[#b45309]' : 'text-[#334155]'}`}>{money(row.balance)}</td>
                    <td className="px-4 py-3.5">
                      <PaymentCell row={row} />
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
    </div>
  )
}
