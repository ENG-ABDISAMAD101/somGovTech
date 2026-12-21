'use client'

import { useEffect, useState } from 'react'
import { SourceBadge } from '@somgov/ui'
import { useApi } from '@/lib/auth'
import { useI18n } from '@/lib/i18n'

export default function ReportsPage() {
  const { api } = useApi()
  const { t } = useI18n()
  const [overview, setOverview] = useState<any>(null)
  const [revenue, setRevenue] = useState<any>(null)
  useEffect(() => {
    api<any>('/reports/overview').then(setOverview)
    api<any>('/reports/revenue').then(setRevenue).catch(() => setRevenue(null))
  }, [api])
  const max = revenue ? Math.max(1, ...Object.values(revenue.byMonth).map((row: any) => row.verified + row.unverified)) : 1
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="font-serif text-4xl">{t('nav.reports')}</h1>
        {revenue ? <SourceBadge source="simulated" /> : null}
      </div>
      <div className="grid gap-3 sm:grid-cols-4">
        {overview ? ['vehicles', 'detections', 'documents', 'incidents'].map((key) => (
          <article key={key} className="rounded-3xl border border-white/10 p-4">
            <p className="text-xs uppercase text-mist">{key}</p>
            <p className="font-serif text-3xl">{overview[key]}</p>
          </article>
        )) : null}
      </div>
      {revenue ? (
        <div className="flex h-48 items-end gap-3 rounded-3xl border border-white/10 p-4">
          {Object.entries(revenue.byMonth).map(([month, value]: any) => (
            <div key={month} className="flex flex-1 flex-col items-center gap-2">
              <div className="w-full rounded-t-xl bg-lagoon" style={{ height: `${((value.verified + value.unverified) / max) * 100}%` }} />
              <span className="text-xs text-mist">{month}</span>
            </div>
          ))}
        </div>
      ) : <p className="text-mist">Revenue is limited to finance administrators.</p>}
    </div>
  )
}
