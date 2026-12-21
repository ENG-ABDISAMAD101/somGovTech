'use client'

import dynamic from 'next/dynamic'
import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import { NOT_A_VIOLATION, TRACE_DISCLAIMER } from '@somgov/shared'
import { Button, Field, SourceBadge, StatusChip, TextArea, TextInput } from '@somgov/ui'
import { useApi } from '@/lib/auth'
import { useI18n } from '@/lib/i18n'
import { SplitSkeleton } from '@/components/skeletons'

const MapView = dynamic(() => import('@/components/map-view'), { ssr: false })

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

  if (error) return <p className="text-rose-300">{error}</p>
  if (!vehicle) return <SplitSkeleton video={false} />
  const licenseTone = vehicle.licenseStatus === 'valid' ? 'GREEN' : vehicle.licenseStatus === 'expired' ? 'YELLOW' : 'GRAY'

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-gold">{vehicle.category}</p>
          <h1 className="font-serif text-5xl tracking-[0.08em]">{vehicle.plate.raw}</h1>
          <div className="mt-3 flex flex-wrap gap-2">
            <StatusChip tone={vehicle.taxStatus} label={`${t(`status.tax.${vehicle.taxStatus}`)} tax`} />
            <StatusChip tone={licenseTone} label={`${t(`status.license.${vehicle.licenseStatus}`)} licence`} />
            <SourceBadge source={vehicle.source} />
          </div>
        </div>
        <div className="max-w-sm text-sm text-mist">{vehicle.owner ? vehicle.owner.name : 'Owner hidden for this role'}</div>
      </div>
      {vehicle.demoVerificationCode ? (
        <p className="rounded-2xl border border-gold/40 bg-gold/10 px-4 py-3 text-sm">Demo verification code {vehicle.demoVerificationCode}. Super admin only.</p>
      ) : null}
      <div className="grid gap-3 md:grid-cols-3">
        <Button onClick={() => act(`/vehicles/${vehicle.id}/validate`)}>Validate record</Button>
        <Button variant="ghost" onClick={() => act(`/vehicles/${vehicle.id}/flag`, { reason })}>Flag for investigation</Button>
        <Button variant="ghost" onClick={() => act(`/vehicles/${vehicle.id}/${vehicle.status === 'suspended' ? 'activate' : 'suspend'}`, { reason })}>
          {vehicle.status === 'suspended' ? 'Activate' : 'Suspend'}
        </Button>
      </div>
      <Field label={t('field.reason')}>
        <TextInput value={reason} onChange={(event) => setReason(event.target.value)} />
      </Field>
      <section className="rounded-3xl border border-white/10 p-4">
        <h2 className="font-serif text-2xl">{t('action.trace')}</h2>
        <p className="mt-1 text-sm text-gold">{TRACE_DISCLAIMER}</p>
        <p className="mt-1 text-sm text-mist">{NOT_A_VIOLATION}</p>
        <div className="mt-4 h-[380px] overflow-hidden rounded-2xl">
          <MapView
            segments={[]}
            route={(trace?.route ?? []).map((stop: any) => ({ coordinates: stop.coordinates, label: stop.cameraName }))}
          />
        </div>
        <ul className="mt-4 space-y-2 text-sm">
          {(trace?.history ?? []).map((item: any) => (
            <li key={item.id} className="flex flex-wrap items-center gap-2 rounded-2xl bg-white/5 px-3 py-2">
              <span>{item.cameraId}</span>
              <span className="text-mist">{item.timestamp}</span>
              <SourceBadge source={item.source} />
              {item.registry === 'missing' ? <span>{t('detection.missingRegistry')}</span> : null}
              {item.reviewStatus === 'needs_review' ? <span>{t('detection.needsReview')}</span> : null}
            </li>
          ))}
          {!trace?.history?.length ? <li className="text-mist">{t('empty')}</li> : null}
        </ul>
      </section>
      {vehicle.assessments ? (
        <section>
          <h2 className="font-serif text-2xl">Tax</h2>
          <ul className="mt-3 space-y-2 text-sm">
            {vehicle.assessments.map((row: any) => (
              <li key={row.id} className="rounded-2xl border border-white/10 px-3 py-2">
                {row.period}: {row.amountPaid}/{row.amount} due {row.dueAt.slice(0, 10)} <SourceBadge source={row.source} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {vehicle.licenses ? (
        <section>
          <h2 className="font-serif text-2xl">Licence</h2>
          {vehicle.licenses.map((row: any) => (
            <p key={row.id} className="mt-2 text-sm">{row.licenseNumber} · expires {row.expiresAt.slice(0, 10)} <SourceBadge source={row.source} /></p>
          ))}
        </section>
      ) : null}
      <section>
        <h2 className="font-serif text-2xl">Registration history</h2>
        <ul className="mt-2 space-y-1 text-sm text-mist">
          {(vehicle.registrationHistory ?? []).map((row: any, index: number) => (
            <li key={index}>{row.at?.slice(0, 16)} · {row.action} · {row.reason}</li>
          ))}
        </ul>
      </section>
      <TextArea readOnly value={vehicle.investigation ? JSON.stringify(vehicle.investigation) : ''} className="hidden" />
    </div>
  )
}
