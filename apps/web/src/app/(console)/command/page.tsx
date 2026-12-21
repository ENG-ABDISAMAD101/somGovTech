'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import {
  AlertTriangle,
  ArrowUpRight,
  Car,
  Cctv,
  FileText,
  MapPin,
  Radio,
  Shield,
  Users,
} from 'lucide-react'
import { useApi } from '@/lib/auth'
import { useI18n } from '@/lib/i18n'

type Overview = {
  vehicles?: number
  detections?: number
  camerasOnline?: number
  camerasOffline?: number
  incidents?: number
  checkpoints?: number
  documents?: number
  users?: number
}

type StatTone = 'white' | 'green' | 'amber' | 'blue' | 'rose'

const tones: Record<StatTone, { card: string; icon: string }> = {
  white: { card: 'bg-white border-[#e2e8f0]', icon: 'bg-[#f1f5f9] text-[#0f172a]' },
  green: { card: 'bg-[#f0fdf4] border-[#dcfce7]', icon: 'bg-white/80 text-[#15803d]' },
  amber: { card: 'bg-[#fffbeb] border-[#fef3c7]', icon: 'bg-white/80 text-[#b45309]' },
  blue: { card: 'bg-[#eff6ff] border-[#dbeafe]', icon: 'bg-white/80 text-[#1d4ed8]' },
  rose: { card: 'bg-[#fff1f2] border-[#ffe4e6]', icon: 'bg-white/80 text-[#e11d48]' },
}

function SkeletonBlock({ className = '' }: { className?: string }) {
  return <div className={`skeleton ${className}`} />
}

function CommandSkeleton() {
  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <SkeletonBlock className="h-9 w-56" />
        <SkeletonBlock className="h-4 w-72 max-w-full" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 8 }).map((_, index) => (
          <div key={index} className="rounded-2xl border border-[#e2e8f0] bg-white p-5">
            <div className="flex items-start justify-between">
              <SkeletonBlock className="h-4 w-24" />
              <SkeletonBlock className="h-9 w-9 rounded-xl" />
            </div>
            <SkeletonBlock className="mt-6 h-9 w-20" />
          </div>
        ))}
      </div>
    </div>
  )
}

function StatCard({
  label,
  value,
  icon: Icon,
  tone,
  href,
  hint,
}: {
  label: string
  value: string | number
  icon: typeof Car
  tone: StatTone
  href?: string
  hint?: string
}) {
  const style = tones[tone]
  const body = (
    <article
      className={`group relative overflow-hidden rounded-2xl border p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition hover:-translate-y-0.5 hover:shadow-[0_12px_28px_rgba(15,23,42,0.07)] ${style.card}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[13px] font-medium text-[#64748b]">{label}</p>
          <p className="mt-3 text-[32px] font-semibold leading-none tracking-tight text-[#0f172a]">
            {value}
          </p>
          {hint ? <p className="mt-2 text-xs text-[#94a3b8]">{hint}</p> : null}
        </div>
        <span className={`flex h-10 w-10 items-center justify-center rounded-xl ${style.icon}`}>
          <Icon className="h-[18px] w-[18px]" strokeWidth={1.85} />
        </span>
      </div>
      {href ? (
        <span className="absolute bottom-4 right-4 text-[#94a3b8] opacity-0 transition group-hover:opacity-100">
          <ArrowUpRight className="h-4 w-4" />
        </span>
      ) : null}
    </article>
  )
  return href ? (
    <Link href={href} className="block focus:outline-none">
      {body}
    </Link>
  ) : (
    body
  )
}

export default function CommandPage() {
  const { api } = useApi()
  const { t } = useI18n()
  const [data, setData] = useState<Overview | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    api<Overview>('/reports/overview')
      .then((body) => {
        if (alive) setData(body)
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : 'Failed to load')
      })
    return () => {
      alive = false
    }
  }, [api])

  if (error) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
        {error}
      </div>
    )
  }

  if (!data) return <CommandSkeleton />

  const cards = [
    {
      label: 'Vehicles',
      value: data.vehicles ?? 0,
      icon: Car,
      tone: 'white' as const,
      href: '/vehicles',
      hint: 'Registry records',
    },
    {
      label: 'Detections',
      value: data.detections ?? 0,
      icon: Radio,
      tone: 'blue' as const,
      href: '/live',
      hint: 'Live camera detections',
    },
    {
      label: 'Cameras online',
      value: data.camerasOnline ?? 0,
      icon: Cctv,
      tone: 'green' as const,
      href: '/cameras',
      hint: data.camerasOffline ? `${data.camerasOffline} offline` : 'All linked',
    },
    {
      label: 'Open incidents',
      value: data.incidents ?? 0,
      icon: AlertTriangle,
      tone: (data.incidents ?? 0) > 0 ? ('rose' as const) : ('amber' as const),
      href: '/traffic',
      hint: 'Traffic events',
    },
    {
      label: 'Checkpoints',
      value: data.checkpoints ?? 0,
      icon: Shield,
      tone: 'amber' as const,
      href: '/checkpoints',
      hint: 'Active posts',
    },
    {
      label: 'Documents',
      value: data.documents ?? 0,
      icon: FileText,
      tone: 'white' as const,
      href: '/documents',
      hint: 'Knowledge base',
    },
    ...(data.users !== undefined
      ? [
          {
            label: 'Users',
            value: data.users,
            icon: Users,
            tone: 'blue' as const,
            href: '/users',
            hint: 'Platform accounts',
          },
        ]
      : []),
    {
      label: 'Districts live',
      value: 'Mogadishu',
      icon: MapPin,
      tone: 'green' as const,
      href: '/traffic',
      hint: 'Banaadir coverage',
    },
  ]

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-serif text-[40px] font-semibold leading-none tracking-tight text-[#0f172a]">
          {t('nav.command')}
        </h1>
        <p className="mt-3 max-w-2xl text-[15px] text-[#64748b]">
          Live picture of tax, traffic, cameras, and government operations across Mogadishu.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map((card) => (
          <StatCard key={card.label} {...card} />
        ))}
      </div>
    </div>
  )
}
