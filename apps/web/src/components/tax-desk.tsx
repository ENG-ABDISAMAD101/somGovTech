'use client'

import { useEffect, useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import { toast } from 'sonner'
import { hasPermission } from '@somgov/shared'
import { API, useApi, useAuth } from '@/lib/auth'
import { Chip, money, paymentTone } from '@/components/anpr-ui'

type Veh = {
  id: string
  plate?: { raw?: string }
  owner?: { name?: string } | null
  category?: string
  taxSummary?: { paymentStatus?: string; outstandingBalance?: number } | null
}
type Assessment = { id: string; amount: number; dueAt: string; period: string }
type Payment = { id: string; assessmentId: string; amount: number; method: string; reference?: string; verified: boolean; paidAt: string }

const inputCls = 'h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none'
const btn = 'h-9 rounded-lg bg-[#047857] px-3 text-sm font-semibold text-white hover:bg-[#065f46] disabled:opacity-50'

/** Assign assessments, record payments and verify them. Uses the existing /tax endpoints; never touches taxStatus. */
export function TaxDesk({ onChanged }: { onChanged: () => void }) {
  const { api, token } = useApi()
  const { user } = useAuth()
  const allowed = Boolean(user && hasPermission(user.role, 'tax:write'))
  const [vehicles, setVehicles] = useState<Veh[]>([])
  const [q, setQ] = useState('')
  const [sel, setSel] = useState<Veh | null>(null)
  const [assessments, setAssessments] = useState<Assessment[]>([])
  const [payments, setPayments] = useState<Payment[]>([])
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({ amount: '', period: String(new Date().getFullYear()), dueAt: '' })
  const [pay, setPay] = useState<Record<string, { amount: string; method: string; reference: string; full: boolean; confirm: boolean; open: boolean }>>({})

  useEffect(() => {
    if (!allowed) return
    api<{ vehicles: Veh[] }>('/vehicles').then((b) => setVehicles(b.vehicles ?? [])).catch((err) => toast.error(err instanceof Error ? err.message : 'Could not load vehicles'))
  }, [api, allowed])

  async function loadVehicle(v: Veh) {
    const [a, p, list] = await Promise.all([
      api<{ assessments: Assessment[] }>(`/tax/assessments?vehicleId=${v.id}`),
      api<{ payments: Payment[] }>(`/tax/payments?vehicleId=${v.id}`),
      api<{ vehicles: Veh[] }>('/vehicles'),
    ])
    setAssessments(a.assessments ?? [])
    setPayments(p.payments ?? [])
    setVehicles(list.vehicles ?? [])
    setSel(list.vehicles?.find((x) => x.id === v.id) ?? v)
  }

  const matches = useMemo(() => {
    const key = q.replace(/[^a-z0-9]/gi, '').toLowerCase()
    if (!key) return []
    return vehicles.filter((v) => String(v.plate?.raw ?? '').replace(/[^a-z0-9]/gi, '').toLowerCase().includes(key)).slice(0, 6)
  }, [q, vehicles])

  async function run(fn: () => Promise<unknown>, ok: string) {
    setBusy(true)
    try {
      await fn()
      toast.success(ok)
      if (sel) await loadVehicle(sel)
      onChanged()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Request failed')
    } finally {
      setBusy(false)
    }
  }

  async function receipt(id: string) {
    try {
      const res = await fetch(`${API}/tax/payments/${id}/receipt`, { headers: { Authorization: `Bearer ${token}` } })
      if (!res.ok) throw new Error('Receipt unavailable')
      window.open(URL.createObjectURL(await res.blob()), '_blank')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Receipt unavailable')
    }
  }

  if (!allowed) return null

  const verifiedFor = (id: string) => payments.filter((p) => p.assessmentId === id && p.verified).reduce((s, p) => s + p.amount, 0)
  const recordedFor = (id: string) => payments.filter((p) => p.assessmentId === id).reduce((s, p) => s + p.amount, 0)

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <h2 className="text-base font-semibold text-[#0B1F3A]">Assign tax and record payments</h2>
      <p className="mt-0.5 text-xs text-slate-600">
        Demo configuration on the fictional registry. A payment counts as paid only after it is explicitly verified. Nothing here edits the tax status directly.
      </p>
      <div className="relative mt-3 max-w-md">
        <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search vehicle by plate, e.g. BN-2290" className={`${inputCls} w-full pl-9`} aria-label="Search vehicle by plate" />
      </div>
      {q && !matches.length ? <p className="mt-2 text-sm text-slate-500">No vehicle with that plate in the demo registry ({vehicles.length} searched).</p> : null}
      {matches.length ? (
        <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200">
          {matches.map((v) => (
            <li key={v.id}>
              <button type="button" onClick={() => void loadVehicle(v)} className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-slate-50 ${sel?.id === v.id ? 'bg-emerald-50' : ''}`}>
                <span className="font-mono font-semibold">{v.plate?.raw}</span>
                <span className="text-slate-600">{v.owner?.name ?? 'Owner not on file'}</span>
                <Chip tone={paymentTone(v.taxSummary?.paymentStatus)}>{String(v.taxSummary?.paymentStatus ?? 'no_assessment').replace(/_/g, ' ')}</Chip>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {sel ? (
        <div className="mt-4 space-y-4 border-t border-slate-100 pt-4">
          <p className="text-sm font-semibold text-[#0B1F3A]">
            {sel.plate?.raw} <span className="font-normal text-slate-600">· {sel.owner?.name ?? 'Owner not on file'}</span>
          </p>

          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              const amount = Number(form.amount)
              if (!(amount > 0)) return toast.error('Enter an amount above 0')
              if (!form.dueAt) return toast.error('Choose a due date')
              void run(
                () => api('/tax/assessments', { method: 'POST', body: JSON.stringify({ vehicleId: sel.id, amount, period: form.period.trim(), dueAt: new Date(`${form.dueAt}T00:00:00Z`).toISOString(), source: 'simulated' }) }),
                'Assessment assigned',
              )
            }}
          >
            <label className="text-xs text-slate-600">Amount<input type="number" min="0" step="any" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} className={`${inputCls} mt-1 block w-28`} /></label>
            <label className="text-xs text-slate-600">Period<input value={form.period} onChange={(e) => setForm({ ...form, period: e.target.value })} className={`${inputCls} mt-1 block w-28`} /></label>
            <label className="text-xs text-slate-600">Due date<input type="date" value={form.dueAt} onChange={(e) => setForm({ ...form, dueAt: e.target.value })} className={`${inputCls} mt-1 block`} /></label>
            <button type="submit" disabled={busy} className={btn}>Assign tax</button>
          </form>

          {assessments.length === 0 ? <p className="text-sm text-slate-500">No assessment yet. Tax not assigned.</p> : null}
          {assessments.map((a) => {
            const verified = verifiedFor(a.id)
            const recorded = recordedFor(a.id)
            const f = pay[a.id] ?? { amount: '', method: 'cash', reference: '', full: false, confirm: false, open: false }
            const remaining = Math.max(0, Math.round((a.amount - recorded) * 100) / 100)
            const fullyPaid = verified + 0.0001 >= a.amount
            const mine = payments.filter((p) => p.assessmentId === a.id)
            return (
              <div key={a.id} className="rounded-xl border border-slate-200 p-3">
                <p className="flex items-center gap-2 text-sm font-semibold text-[#0B1F3A]">
                  {a.period} · due {String(a.dueAt).slice(0, 10)}
                  {fullyPaid ? <span className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2 py-0.5 text-xs font-semibold text-white" title="Fully paid and verified">✓ Fully paid and verified</span> : null}
                </p>
                <p className="mt-1 text-xs text-slate-600">
                  Assessed {money(a.amount)} · Verified paid {money(verified)} · Outstanding {money(Math.max(0, a.amount - verified))}
                  {recorded > verified ? ` · ${money(recorded - verified)} recorded, awaiting verification` : ''}
                </p>
                {mine.length ? (
                  <ul className="mt-2 space-y-1">
                    {mine.map((p) => (
                      <li key={p.id} className="flex flex-wrap items-center gap-2 text-sm">
                        <span>{money(p.amount)} · {p.method}{p.reference ? ` · ${p.reference}` : ''} · {String(p.paidAt).slice(0, 16).replace('T', ' ')}</span>
                        <button type="button" onClick={() => void receipt(p.id)} className="text-xs font-semibold text-[#047857] hover:underline">Receipt</button>
                        {p.verified ? (
                          <Chip tone="green">Verified</Chip>
                        ) : (
                          <>
                            <Chip tone="amber">Awaiting verification</Chip>
                            <button type="button" disabled={busy} onClick={() => void run(() => api(`/tax/payments/${p.id}/verify`, { method: 'POST' }), 'Payment verified')} className="rounded-md border border-emerald-700 px-2 py-0.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 disabled:opacity-50">
                              Verify payment
                            </button>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {remaining > 0.0001 ? (
                  f.open ? (
                    <form
                      className="mt-3 space-y-3 rounded-lg bg-slate-50 p-3"
                      onSubmit={(e) => {
                        e.preventDefault()
                        const amount = f.full ? remaining : Number(f.amount)
                        if (!(amount > 0)) return toast.error('Enter an amount above 0')
                        if (amount > remaining + 0.0001) return toast.error(`Maximum payable is ${money(remaining)}`)
                        if (!f.confirm) return toast.error('Confirm that the money was received')
                        void run(
                          () => api('/tax/payments', { method: 'POST', body: JSON.stringify({ assessmentId: a.id, amount, method: f.method, reference: f.reference.trim() || undefined, confirmReceived: true, source: 'simulated' }) }),
                          'Payment recorded and verified',
                        ).then(() => setPay((st) => ({ ...st, [a.id]: { amount: '', method: f.method, reference: '', full: false, confirm: false, open: false } })))
                      }}
                    >
                      <div className="flex flex-wrap items-end gap-2">
                        <label className="text-xs text-slate-600">Payment amount
                          <input type="number" min="0" step="any" disabled={f.full} value={f.full ? String(remaining) : f.amount} onChange={(e) => setPay({ ...pay, [a.id]: { ...f, amount: e.target.value } })} className={`${inputCls} mt-1 block w-28 disabled:bg-slate-100`} />
                        </label>
                        <label className="text-xs text-slate-600">Method
                          <select value={f.method} onChange={(e) => setPay({ ...pay, [a.id]: { ...f, method: e.target.value } })} className={`${inputCls} mt-1 block`}>
                            <option value="cash">Cash</option><option value="mobile">Mobile</option><option value="bank">Bank</option>
                          </select>
                        </label>
                        <label className="text-xs text-slate-600">Reference (optional)<input value={f.reference} onChange={(e) => setPay({ ...pay, [a.id]: { ...f, reference: e.target.value } })} className={`${inputCls} mt-1 block w-36`} /></label>
                      </div>
                      <label className="flex items-center gap-2 text-sm text-slate-800">
                        <input type="checkbox" checked={f.full} onChange={(e) => setPay({ ...pay, [a.id]: { ...f, full: e.target.checked, amount: e.target.checked ? String(remaining) : f.amount } })} />
                        Full payment (fills the remaining {money(remaining)})
                      </label>
                      <label className="flex items-center gap-2 text-sm text-slate-800">
                        <input type="checkbox" checked={f.confirm} onChange={(e) => setPay({ ...pay, [a.id]: { ...f, confirm: e.target.checked } })} />
                        I confirm this money was received
                      </label>
                      <div className="flex gap-2">
                        <button type="submit" disabled={busy || !f.confirm} className={btn}>Confirm &amp; Record Payment</button>
                        <button type="button" onClick={() => setPay({ ...pay, [a.id]: { ...f, open: false } })} className="h-9 rounded-lg border border-slate-300 px-3 text-sm text-slate-700 hover:bg-white">Cancel</button>
                      </div>
                    </form>
                  ) : (
                    <button type="button" onClick={() => setPay({ ...pay, [a.id]: { ...f, open: true } })} className={`${btn} mt-3`}>Record Payment</button>
                  )
                ) : (
                  <p className="mt-2 text-xs text-slate-500">Fully recorded. No further payment can be added.</p>
                )}
              </div>
            )
          })}
        </div>
      ) : null}
    </section>
  )
}
