import { AlertTriangle, Check, CircleHelp, Clock3, Minus } from 'lucide-react'
import { cn } from './cn'

const tones = {
  RED: 'bg-rose-500/15 text-rose-100 ring-rose-300/40',
  GREEN: 'bg-emerald-400/15 text-emerald-100 ring-emerald-300/40',
  YELLOW: 'bg-amber-300/15 text-amber-100 ring-amber-200/40',
  ORANGE: 'bg-orange-400/15 text-orange-100 ring-orange-300/40',
  GRAY: 'bg-slate-400/15 text-slate-200 ring-slate-300/30',
} as const

const icons = {
  RED: AlertTriangle,
  GREEN: Check,
  YELLOW: Clock3,
  ORANGE: AlertTriangle,
  GRAY: CircleHelp,
}

export type StatusTone = keyof typeof tones

export function StatusChip({
  tone,
  label,
  light = false,
}: {
  tone: StatusTone
  label: string
  light?: boolean
}) {
  const Icon = icons[tone] ?? Minus
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset',
        light && tone === 'GREEN' && 'bg-emerald-50 text-emerald-800 ring-emerald-200',
        light && tone === 'RED' && 'bg-rose-50 text-rose-800 ring-rose-200',
        light && tone === 'YELLOW' && 'bg-amber-50 text-amber-900 ring-amber-200',
        light && tone === 'ORANGE' && 'bg-orange-50 text-orange-900 ring-orange-200',
        light && tone === 'GRAY' && 'bg-slate-100 text-slate-700 ring-slate-200',
        !light && tones[tone],
      )}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden />
      <span>{label}</span>
    </span>
  )
}

export function SourceBadge({
  source,
  light = false,
}: {
  source: 'simulated' | 'recorded' | 'live'
  light?: boolean
}) {
  const label = source === 'simulated' ? 'SIMULATED' : source === 'recorded' ? 'RECORDED' : 'LIVE'
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-bold tracking-[0.14em]',
        source === 'simulated' && (light ? 'bg-amber-100 text-amber-900' : 'bg-gold/15 text-gold'),
        source === 'recorded' && (light ? 'bg-sky-100 text-sky-900' : 'bg-sky-400/15 text-sky-200'),
        source === 'live' && (light ? 'bg-emerald-100 text-emerald-900' : 'bg-lagoon/15 text-lagoon'),
      )}
    >
      {label}
    </span>
  )
}
