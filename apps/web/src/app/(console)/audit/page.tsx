'use client'

import { useEffect, useState } from 'react'
import { useApi } from '@/lib/auth'
import { useI18n } from '@/lib/i18n'
import { ListSkeleton } from '@/components/skeletons'

export default function AuditPage() {
  const { api } = useApi()
  const { t } = useI18n()
  const [logs, setLogs] = useState<any[] | null>(null)
  useEffect(() => { api<any>('/audit').then((body) => setLogs(body.logs)).catch(() => setLogs([])) }, [api])
  return (
    <div>
      <h1 className="font-serif text-4xl">{t('nav.audit')}</h1>
      <ul className="mt-4 divide-y divide-white/10 rounded-3xl border border-white/10">
        {logs === null ? (
          <li>
            <ListSkeleton rows={8} picture={false} />
          </li>
        ) : null}
        {logs?.map((log) => (
          <li key={log.id} className="grid gap-1 px-4 py-3 text-sm md:grid-cols-[180px_1fr_180px]">
            <span>{log.action}</span>
            <span className="text-mist">{log.actorRole} · {log.resource} {log.ip ? `· ${log.ip}` : ''}</span>
            <span className="text-mist">{log.at}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
