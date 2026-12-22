'use client'

import { useEffect, useMemo, useState } from 'react'
import { Activity, KeyRound, Radio, ScanSearch, Search, ShieldAlert, UserCog, Wallet } from 'lucide-react'
import { useApi } from '@/lib/auth'
import { ListSkeleton } from '@/components/skeletons'

type Log = { id: string; action: string; actorRole?: string; resource?: string; ip?: string; at: string }

/** Readable names for the action prefixes the API writes, e.g. "auth:login" */
const CATEGORY: Record<string, { label: string; icon: typeof Activity; tone: string }> = {
  auth: { label: 'Sign-ins', icon: KeyRound, tone: 'bg-neutral-900 text-white' },
  live: { label: 'Live camera', icon: Radio, tone: 'bg-emerald-50 text-emerald-700' },
  detection: { label: 'Detections', icon: ScanSearch, tone: 'bg-sky-50 text-sky-700' },
  ops: { label: 'Alerts', icon: Wallet, tone: 'bg-amber-50 text-amber-700' },
  user: { label: 'Users', icon: UserCog, tone: 'bg-violet-50 text-violet-700' },
}

const ACTION: Record<string, string> = {
  'auth:login': 'Signed in',
  'auth:logout': 'Signed out',
  'live:plate-ocr': 'Plate read',
  'detection:create': 'Camera detection',
}

const category = (action: string) => action.split(':')[0] || 'other'
const title = (action: string) => ACTION[action] ?? action.replace(/[:-]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase())
const role = (value?: string) => (value ? value.replaceAll('_', ' ').toLowerCase() : 'system')

function dayLabel(iso: string) {
  const date = new Date(iso)
  const today = new Date()
  const yesterday = new Date(Date.now() - 86_400_000)
  if (date.toDateString() === today.toDateString()) return 'Today'
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday'
  return date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' })
}

export default function AuditPage() {
  const { api } = useApi()
  const [logs, setLogs] = useState<Log[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [filter, setFilter] = useState<string>('all')
  const [query, setQuery] = useState('')

  useEffect(() => {
    api<{ logs: Log[] }>('/audit')
      .then((body) => setLogs(body.logs ?? []))
      .catch(() => {
        setFailed(true)
        setLogs([])
      })
  }, [api])

  const categories = useMemo(() => {
    const seen = new Map<string, number>()
    for (const log of logs ?? []) seen.set(category(log.action), (seen.get(category(log.action)) ?? 0) + 1)
    return [...seen.entries()].sort((a, b) => b[1] - a[1])
  }, [logs])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (logs ?? []).filter((log) => {
      if (filter !== 'all' && category(log.action) !== filter) return false
      if (!q) return true
      return [log.action, title(log.action), log.actorRole, log.resource, log.ip].some((v) => String(v ?? '').toLowerCase().includes(q))
    })
  }, [logs, filter, query])

  const groups = useMemo(() => {
    const byDay = new Map<string, Log[]>()
    for (const log of shown) {
      const key = dayLabel(log.at)
      byDay.set(key, [...(byDay.get(key) ?? []), log])
    }
    return [...byDay.entries()]
  }, [shown])

  const signIns = (logs ?? []).filter((log) => log.action === 'auth:login').length
  const latest = logs?.[0]?.at

  return (
    <div className="mx-auto max-w-6xl">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-neutral-400">Accountability</p>
          <h1 className="mt-1 font-serif text-4xl text-neutral-900">Audit trail</h1>
          <p className="mt-2 max-w-xl text-sm text-neutral-500">
            Every sign-in, camera read and officer action, in order. Nothing here can be edited.
          </p>
        </div>
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search action, role, IP…"
            className="h-10 w-full rounded-xl border border-neutral-200 bg-white pl-9 pr-3 text-sm text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-neutral-900"
          />
        </div>
      </header>

      <section className="mt-6 grid gap-3 sm:grid-cols-3">
        {[
          { label: 'Events loaded', value: logs ? String(logs.length) : '—', note: 'Most recent entries' },
          { label: 'Sign-ins', value: logs ? String(signIns) : '—', note: 'In the loaded entries' },
          { label: 'Latest event', value: latest ? new Date(latest).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '—', note: latest ? new Date(latest).toLocaleDateString() : 'No events yet' },
        ].map((card) => (
          <div key={card.label} className="rounded-2xl border border-neutral-200 bg-white p-5">
            <p className="text-[12px] font-medium text-neutral-500">{card.label}</p>
            <p className="mt-2 font-serif text-3xl text-neutral-900 tabular-nums">{card.value}</p>
            <p className="mt-1 text-[11.5px] text-neutral-400">{card.note}</p>
          </div>
        ))}
      </section>

      <div className="mt-6 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setFilter('all')}
          aria-pressed={filter === 'all'}
          className={`inline-flex h-9 items-center gap-2 rounded-full px-3.5 text-[12.5px] font-medium transition ${filter === 'all' ? 'bg-neutral-900 text-white' : 'border border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50'}`}
        >
          <Activity className="h-3.5 w-3.5" /> All {logs ? <span className="opacity-60">{logs.length}</span> : null}
        </button>
        {categories.map(([key, count]) => {
          const meta = CATEGORY[key]
          const Icon = meta?.icon ?? ShieldAlert
          return (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              aria-pressed={filter === key}
              className={`inline-flex h-9 items-center gap-2 rounded-full px-3.5 text-[12.5px] font-medium transition ${filter === key ? 'bg-neutral-900 text-white' : 'border border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50'}`}
            >
              <Icon className="h-3.5 w-3.5" /> {meta?.label ?? key} <span className="opacity-60">{count}</span>
            </button>
          )
        })}
      </div>

      <section className="mt-5 overflow-hidden rounded-3xl border border-neutral-200 bg-white">
        {logs === null ? <div className="p-5"><ListSkeleton rows={8} picture={false} /></div> : null}

        {failed ? (
          <p className="px-6 py-14 text-center text-sm text-neutral-500">The audit trail could not be loaded. Check your connection and reload.</p>
        ) : null}

        {logs && !failed && !shown.length ? (
          <div className="px-6 py-14 text-center">
            <p className="text-sm font-medium text-neutral-900">{logs.length ? 'Nothing matches this filter.' : 'No events yet.'}</p>
            <p className="mt-1 text-[12.5px] text-neutral-500">{logs.length ? 'Clear the search or pick another category.' : 'Actions will appear here as people use the system.'}</p>
          </div>
        ) : null}

        {groups.map(([day, items]) => (
          <div key={day}>
            <p className="sticky top-0 border-b border-neutral-100 bg-neutral-50/90 px-5 py-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-500 backdrop-blur">
              {day} <span className="ml-1 text-neutral-400">{items.length}</span>
            </p>
            <ul className="divide-y divide-neutral-100">
              {items.map((log) => {
                const meta = CATEGORY[category(log.action)]
                const Icon = meta?.icon ?? ShieldAlert
                return (
                  <li key={log.id} className="grid grid-cols-[auto_1fr] gap-4 px-5 py-3.5 transition hover:bg-neutral-50 md:grid-cols-[auto_1fr_auto_auto] md:items-center">
                    <span className={`flex h-9 w-9 items-center justify-center rounded-xl ${meta?.tone ?? 'bg-neutral-100 text-neutral-600'}`}>
                      <Icon className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-[14px] font-medium text-neutral-900">{title(log.action)}</p>
                      <p className="mt-0.5 truncate text-[12px] text-neutral-500">
                        <span className="capitalize">{role(log.actorRole)}</span>
                        {log.resource ? <> · {log.resource}</> : null}
                      </p>
                    </div>
                    <span className="hidden font-mono text-[11.5px] text-neutral-400 md:block">{log.ip || '—'}</span>
                    <time className="col-span-2 text-[12px] tabular-nums text-neutral-500 md:col-span-1 md:text-right" dateTime={log.at}>
                      {new Date(log.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                    </time>
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
      </section>
    </div>
  )
}
