'use client'

import dynamic from 'next/dynamic'
import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { NOT_A_VIOLATION, TRACE_DISCLAIMER } from '@somgov/shared'
import { Button, Field, SourceBadge, StatusChip, TextArea, TextInput } from '@somgov/ui'
import { useApi } from '@/lib/auth'
import { useI18n } from '@/lib/i18n'
import { SplitSkeleton } from '@/components/skeletons'
import { Chip, TaxSummaryCard } from '@/components/anpr-ui'

/** Hidden for the presentation. The API still returns the code; verification logic is unchanged. */
const SHOW_DEMO_VERIFICATION_CODE = false

const MapView = dynamic(() => import('@/components/map-view'), { ssr: false })

const card = 'rounded-2xl border border-slate-200 bg-white p-5 shadow-sm'

export default function VehicleDetailPage() {
  const params = useParams<{ id: string }>()
  const { api } = useApi()
  const { t } = useI18n()
  const [vehicle, setVehicle] = useState<any>(null)
  const [trace, setTrace] = useState<any>(null)
  const [reason, setReason] = useState('Checked against the registry')
  const [error, setError] = useState('')

  async function load() {
    try {
      const [nextVehicle, nextTrace] = await Promise.all([
        api<any>(`/vehicles/${params.id}`),
        api<any>(`/vehicles/${params.id}/trace`).catch(() => null),
      ])
      setVehicle(nextVehicle)
      setTrace(nextTrace)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed')
    }
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.id])

  async function act(path: string, body?: unknown) {
    await api(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined })
    await load()
  }

  if (error) return <p className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900">{error}</p>
  if (!vehicle) return <SplitSkeleton video={false} />
  const licenseTone = vehicle.licenseStatus === 'valid' ? 'GREEN' : vehicle.licenseStatus === 'expired' ? 'YELLOW' : 'GRAY'

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className={`${card} flex flex-wrap items-start justify-between gap-4`}>
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">{vehicle.category}</p>
          <h1 className="font-mono text-4xl font-bold tracking-[0.1em] text-[#0B1F3A]">{vehicle.plate.raw}</h1>
          <div className="mt-3 flex flex-wrap gap-2">
            <Chip tone="navy">Registry: {vehicle.status ?? 'active'}</Chip>
            <StatusChip light tone={licenseTone} label={`Licence: ${t(`status.license.${vehicle.licenseStatus}`)}`} />
            <SourceBadge source={vehicle.source} />
          </div>
        </div>
        <div className="max-w-sm text-sm text-slate-600">{vehicle.owner ? <><span className="text-xs text-slate-500">Owner</span><br /><span className="font-semibold text-[#0B1F3A]">{vehicle.owner.name}</span></> : 'Owner hidden for this role'}</div>
      </div>

      {SHOW_DEMO_VERIFICATION_CODE && vehicle.demoVerificationCode ? (
        <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">Demo verification code {vehicle.demoVerificationCode}. Super admin only.</p>
      ) : null}

      <section className={card}>
        <h2 className="text-lg font-semibold text-[#0B1F3A]">Tax payment</h2>
        <p className="mb-3 text-sm text-slate-500">Payment and deadline status from assessments and payments. Separate from the licence above.</p>
        <TaxSummaryCard summary={vehicle.taxSummary} />
      </section>

      {vehicle.licenses ? (
        <section className={card}>
          <h2 className="text-lg font-semibold text-[#0B1F3A]">Licence</h2>
          {vehicle.licenses.length ? vehicle.licenses.map((row: any) => (
            <p key={row.id} className="mt-2 text-sm text-slate-700">{row.licenseNumber} · expires {row.expiresAt.slice(0, 10)} <SourceBadge source={row.source} /></p>
          )) : <p className="mt-2 text-sm text-slate-500">No licence on record.</p>}
        </section>
      ) : null}

      <section className={card}>
        <h2 className="text-lg font-semibold text-[#0B1F3A]">Record actions</h2>
        <div className="mt-3 grid gap-3 md:grid-cols-3">
          <Button onClick={() => act(`/vehicles/${vehicle.id}/validate`)}>Validate record</Button>
          <Button variant="ghost" onClick={() => act(`/vehicles/${vehicle.id}/flag`, { reason })}>Flag for review</Button>
          <Button variant="ghost" onClick={() => act(`/vehicles/${vehicle.id}/${vehicle.status === 'suspended' ? 'activate' : 'suspend'}`, { reason })}>
            {vehicle.status === 'suspended' ? 'Activate' : 'Suspend'}
          </Button>
        </div>
        <div className="mt-3">
          <Field label={t('field.reason')}>
            <TextInput value={reason} onChange={(event) => setReason(event.target.value)} />
          </Field>
        </div>
      </section>

      <section className={card}>
        <h2 className="text-lg font-semibold text-[#0B1F3A]">{t('action.trace')}</h2>
        <p className="mt-1 text-sm text-amber-800">{TRACE_DISCLAIMER}</p>
        <p className="mt-1 text-sm text-slate-600">{NOT_A_VIOLATION}</p>
        <div className="mt-4 h-[340px] overflow-hidden rounded-xl">
          <MapView
            segments={[]}
            route={(trace?.route ?? []).map((stop: any) => ({ coordinates: stop.coordinates, label: stop.cameraName }))}
          />
        </div>
        <ul className="mt-4 space-y-2 text-sm">
          {(trace?.history ?? []).map((item: any) => (
            <li key={item.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-slate-700">
              <span>{item.cameraId}</span>
              <span className="text-slate-500">{item.timestamp}</span>
              <SourceBadge source={item.source} />
              {item.registry === 'missing' ? <span>No demo registry record (not proof of non-registration)</span> : null}
              {item.reviewStatus === 'needs_review' ? <span>{t('detection.needsReview')}</span> : null}
            </li>
          ))}
          {!trace?.history?.length ? <li className="text-slate-500">{t('empty')}</li> : null}
        </ul>
      </section>

      <section className={card}>
        <h2 className="text-lg font-semibold text-[#0B1F3A]">Registration history</h2>
        <ul className="mt-2 space-y-1 text-sm text-slate-600">
          {(vehicle.registrationHistory ?? []).map((row: any, index: number) => (
            <li key={index}>{row.at?.slice(0, 16)} · {row.action} · {row.reason}</li>
          ))}
        </ul>
      </section>
      <TextArea readOnly value={vehicle.investigation ? JSON.stringify(vehicle.investigation) : ''} className="hidden" />
    </div>
  )
}
