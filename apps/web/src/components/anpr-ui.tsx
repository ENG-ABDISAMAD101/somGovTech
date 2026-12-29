'use client'

import { AlertTriangle, Info } from 'lucide-react'

/** Shown on every console page: the registry behind these screens is fictional demo data. */
export function FictionalRegistryNotice({ compact = false }: { compact?: boolean }) {
  return (
    <div
      role="note"
      className={`flex items-center gap-2 border-b border-[#FCD34D]/60 bg-[#FFFBEB] text-[#78350F] ${compact ? 'px-3 py-1.5 text-[11.5px]' : 'px-4 py-2 text-[12.5px]'}`}
    >
      <Info className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
      <span>
        <strong>Fictional demo registry.</strong> Records here are made up for a proof of concept. AI readings are preliminary and
        need human verification. They never establish a violation.
      </span>
    </div>
  )
}

export const PAYMENT_LABEL: Record<string, string> = {
  paid_verified: 'Paid and verified',
  paid_unverified: 'Awaiting verification',
  partially_paid: 'Partially paid',
  unpaid: 'Unpaid',
  no_assessment: 'Tax not assigned',
}

const DUE_LABEL: Record<string, string> = {
  settled: 'Settled',
  not_yet_due: 'Not yet due',
  overdue: 'Overdue',
  due_date_unknown: 'Due date unknown',
}

export type TaxSummaryLike = {
  paymentStatus?: string
  outstandingBalance?: number
  pendingVerificationAmount?: number
  pendingVerificationCount?: number
  overdueCount?: number
  overdueAmount?: number
  nextDueAt?: string | null
  totalAssessed?: number
  totalPaid?: number
  totalVerified?: number
  assessments?: Array<{ id: string | null; amount: number; amountPaid: number; verifiedAmount?: number; balance: number; paymentStatus: string; dueAt: string | null; dueState: string }>
  notice?: string
}

type Tone = 'green' | 'amber' | 'red' | 'slate' | 'navy'
const TONE: Record<Tone, string> = {
  green: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
  amber: 'bg-amber-50 text-amber-900 ring-amber-200',
  red: 'bg-rose-50 text-rose-800 ring-rose-200',
  slate: 'bg-slate-100 text-slate-700 ring-slate-200',
  navy: 'bg-[#E8EEF7] text-[#0B1F3A] ring-[#C5D3E8]',
}

export function Chip({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${TONE[tone]}`}>{children}</span>
}

export function paymentTone(status?: string): Tone {
  if (status === 'paid_verified') return 'green'
  if (status === 'unpaid' || status === 'partially_paid') return 'red'
  if (status === 'paid_unverified') return 'amber'
  return 'slate'
}

export const money = (n?: number | null) => (typeof n === 'number' ? n.toLocaleString(undefined, { maximumFractionDigits: 2 }) : '—')
const day = (iso?: string | null) => (iso ? iso.slice(0, 10) : '—')

/** Payment status and deadline status, shown separately. Licence expiry is not part of this card. */
export function TaxSummaryCard({ summary }: { summary?: TaxSummaryLike | null }) {
  if (!summary) return <p className="text-sm text-slate-500">No tax summary available for this role.</p>
  const status = summary.paymentStatus ?? 'no_assessment'
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Chip tone={paymentTone(status)}>Payment: {PAYMENT_LABEL[status] ?? status}</Chip>
        {summary.overdueCount ? <Chip tone="red">{summary.overdueCount} overdue · {money(summary.overdueAmount)}</Chip> : null}
        {summary.pendingVerificationCount ? <Chip tone="amber">{summary.pendingVerificationCount} payment(s) awaiting verification</Chip> : null}
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <div><dt className="text-slate-500">Assessed</dt><dd className="font-semibold text-[#0B1F3A]">{money(summary.totalAssessed)}</dd></div>
        <div><dt className="text-slate-500">Verified paid</dt><dd className="font-semibold text-[#0B1F3A]">{money(summary.totalVerified ?? summary.totalPaid)}</dd></div>
        <div><dt className="text-slate-500">Outstanding</dt><dd className="font-semibold text-[#0B1F3A]">{money(summary.outstandingBalance)}</dd></div>
        <div><dt className="text-slate-500">Next due</dt><dd className="font-semibold text-[#0B1F3A]">{day(summary.nextDueAt)}</dd></div>
      </dl>
      {summary.assessments?.length ? (
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 text-sm">
          {summary.assessments.map((row, index) => (
            <li key={row.id ?? index} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span>{money(row.verifiedAmount ?? row.amountPaid)} / {money(row.amount)} · due {day(row.dueAt)}</span>
              <span className="flex gap-1.5"><Chip tone={paymentTone(row.paymentStatus)}>{PAYMENT_LABEL[row.paymentStatus] ?? row.paymentStatus}</Chip><Chip tone={row.dueState === 'overdue' ? 'red' : 'slate'}>{DUE_LABEL[row.dueState] ?? row.dueState}</Chip></span>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="text-xs text-slate-500">Paid does not mean legally valid and unpaid does not mean expired. Licence expiry is shown separately.</p>
    </div>
  )
}

/** Verification outcome → the only wording the UI uses for an AI reading. */
export const OUTCOME: Record<string, { label: string; tone: Tone; hint: string }> = {
  candidate_match: { label: 'Possible registry match (unverified)', tone: 'navy', hint: 'The text equals a record in the fictional demo registry. A person must confirm the vehicle.' },
  no_registry_match: { label: 'No record in the demo registry', tone: 'slate', hint: 'Not proof of non-registration. The registry is fictional and incomplete.' },
  manual_review: { label: 'Needs human review', tone: 'amber', hint: 'The reading is uncertain or incomplete.' },
}

export const STATUS_NOTE: Record<string, string> = {
  no_plate: 'No plate was found in this image. That is not evidence about any vehicle.',
  ocr_failed: 'A plate region was found but no text could be read.',
  ocr_unavailable: 'Text recognition is unavailable on the server.',
  model_unavailable: 'The plate detector is unavailable on the server.',
  inference_error: 'The recognition service hit an error.',
  invalid_input: 'This file could not be decoded as an image.',
  low_confidence_ocr: 'Text was read with low confidence.',
}

export const REVIEW_REASON: Record<string, string> = {
  low_ocr_confidence: 'Low OCR confidence',
  low_detection_confidence: 'Low plate-detection confidence',
  unsupported_format: 'Text does not look like a plate',
  multi_line_reading_order_unverified: 'Multi-line reading order unverified',
  ambiguous_layout: 'Ambiguous text layout',
  ambiguous_characters: 'Ambiguous characters',
  no_exact_record_in_registry: 'No exact record in the demo registry',
  registry_unavailable: 'Registry unavailable',
}

export function ReviewReasons({ reasons }: { reasons?: string[] }) {
  if (!reasons?.length) return null
  return (
    <ul className="flex flex-wrap gap-1.5">
      {reasons.map((r) => <li key={r}><Chip tone="amber"><AlertTriangle className="h-3 w-3" />{REVIEW_REASON[r] ?? r.replace(/[:_]/g, ' ')}</Chip></li>)}
    </ul>
  )
}

/** The one prominent status shown for a reading. Registry match first, then payment state. */
export function heroFor(outcome: string | undefined, summary?: TaxSummaryLike | null): { label: string; tone: Tone } {
  if (outcome === 'no_registry_match') return { label: 'No registry match', tone: 'slate' }
  if (outcome !== 'candidate_match') return { label: 'Needs review', tone: 'amber' }
  const st = summary?.paymentStatus ?? 'no_assessment'
  const label = st === 'paid_verified' ? 'Fully paid' : st === 'partially_paid' ? 'Partially paid' : st === 'unpaid' ? 'Unpaid' : st === 'paid_unverified' ? 'Awaiting verification' : 'Tax not assigned'
  return { label, tone: paymentTone(st) }
}

export const HERO_BG: Record<Tone, string> = {
  green: 'bg-emerald-600 text-white',
  red: 'bg-rose-600 text-white',
  amber: 'bg-amber-500 text-white',
  slate: 'bg-slate-500 text-white',
  navy: 'bg-[#0B1F3A] text-white',
}
