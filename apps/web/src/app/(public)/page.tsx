'use client'

import dynamic from 'next/dynamic'
import { FormEvent, useEffect, useState } from 'react'
import Link from 'next/link'
import { DISTRICTS } from '@somgov/shared'
import { Button, Field, SelectInput, SourceBadge, StatusChip, TextArea, TextInput } from '@somgov/ui'
import { useI18n } from '@/lib/i18n'

const MapView = dynamic(() => import('@/components/map-view'), { ssr: false })
const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000'

export default function PublicHome() {
  const { t, locale, setLocale } = useI18n()
  const [segments, setSegments] = useState<any[]>([])
  const [alerts, setAlerts] = useState<any[]>([])
  const [district, setDistrict] = useState('Hodan')
  const [nearby, setNearby] = useState<any[]>([])
  const [routeText, setRouteText] = useState('')
  const [question, setQuestion] = useState('Waa maxay muddada canshuurta baabuurka?')
  const [answer, setAnswer] = useState<any>(null)
  const [origin, setOrigin] = useState('45.3048,2.0144')
  const [destination, setDestination] = useState('45.3182,2.0469')

  useEffect(() => {
    fetch(`${API}/public/traffic`).then((response) => response.json()).then((body) => {
      setSegments(body.segments)
      setAlerts(body.alerts)
    })
  }, [])

  async function share() {
    navigator.geolocation.getCurrentPosition(async (position) => {
      const response = await fetch(`${API}/public/nearby`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ longitude: position.coords.longitude, latitude: position.coords.latitude }),
      })
      const body = await response.json()
      setNearby(body.nearby || [])
    })
  }

  async function route(event: FormEvent) {
    event.preventDefault()
    const [olng, olat] = origin.split(',').map(Number)
    const [dlng, dlat] = destination.split(',').map(Number)
    const response = await fetch(`${API}/public/route`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ origin: [olng, olat], destination: [dlng, dlat] }),
    })
    const body = await response.json()
    setRouteText(`${body.engine}: ${body.distanceKm.toFixed(1)} km. ${body.note || ''} Source ${body.source}.`)
  }

  async function ask(event: FormEvent) {
    event.preventDefault()
    const response = await fetch(`${API}/public/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: question, ministryId: 'min-finance' }),
    })
    setAnswer(await response.json())
  }

  const shown = segments.filter((segment) => segment.district === district)

  return (
    <div className="paper-bg min-h-screen">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-6 py-5">
        <div>
          <p className="font-serif text-2xl text-pine">SOMGOV</p>
          <p className="text-sm text-pine/70">{t('app.tagline')}</p>
        </div>
        <div className="flex gap-3 text-sm">
          <button onClick={() => setLocale(locale === 'en' ? 'so' : 'en')}>{locale === 'en' ? 'SO' : 'EN'}</button>
          <Link href="/ask">{t('public.chat')}</Link>
          <Link href="/login">{t('action.login')}</Link>
        </div>
      </header>
      <main className="mx-auto grid max-w-6xl gap-6 px-6 pb-16 lg:grid-cols-[1.4fr_0.8fr]">
        <section>
          <p className="text-xs uppercase tracking-[0.2em] text-tide">Public traffic</p>
          <h1 className="mt-2 font-serif text-5xl text-pine">{t('public.hero')}</h1>
          <p className="mt-3 max-w-xl text-pine/70">{t('public.sub')}</p>
          <div className="mt-4 h-[460px] overflow-hidden rounded-[28px] border border-pine/10">
            <MapView
              light
              segments={shown}
              incidents={alerts.map((alert) => ({
                id: alert.id,
                note: alert.note,
                type: alert.type,
                coordinates: alert.coordinates,
                validation: alert.validation,
                source: alert.source,
              }))}
            />
          </div>
        </section>
        <aside className="space-y-4">
          <div className="rounded-[28px] bg-white p-5 shadow-sm">
            <Field label={t('field.district')}>
              <SelectInput className="border-pine/10 bg-white text-pine" value={district} onChange={(event) => setDistrict(event.target.value)}>
                {DISTRICTS.map((item) => <option key={item}>{item}</option>)}
              </SelectInput>
            </Field>
            <Button className="mt-3" variant="paper" onClick={share}>{t('public.share')}</Button>
            <ul className="mt-4 space-y-2 text-sm">
              {(nearby.length ? nearby : shown).map((segment) => (
                <li key={segment.id} className="flex items-center justify-between gap-2">
                  <span>{segment.name}</span>
                  <span className="flex items-center gap-2">
                    <StatusChip light tone={segment.congestion === 'GRAY' ? 'GRAY' : segment.congestion} label={t(`status.congestion.${segment.congestion}`)} />
                    <SourceBadge light source={segment.source || 'simulated'} />
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <form className="rounded-[28px] bg-white p-5 shadow-sm" onSubmit={route}>
            <h2 className="font-serif text-2xl">{t('public.route')}</h2>
            <Field label="Origin lng,lat"><TextInput className="border-pine/10 bg-white text-pine" value={origin} onChange={(event) => setOrigin(event.target.value)} /></Field>
            <Field label="Destination lng,lat"><TextInput className="border-pine/10 bg-white text-pine" value={destination} onChange={(event) => setDestination(event.target.value)} /></Field>
            <Button className="mt-3" variant="paper">{t('public.route')}</Button>
            {routeText ? <p className="mt-3 text-sm">{routeText}</p> : null}
          </form>
          <div className="rounded-[28px] bg-white p-5 shadow-sm">
            <h2 className="font-serif text-2xl">{t('public.alerts')}</h2>
            <ul className="mt-3 space-y-2 text-sm">
              {alerts.map((alert) => (
                <li key={alert.id}>{alert.note} · {alert.validation} <SourceBadge light source={alert.source} /></li>
              ))}
              {!alerts.length ? <li>{t('empty')}</li> : null}
            </ul>
          </div>
          <form className="rounded-[28px] bg-white p-5 shadow-sm" onSubmit={ask}>
            <h2 className="font-serif text-2xl">{t('public.chat')}</h2>
            <TextArea className="mt-3 border-pine/10 bg-white text-pine" value={question} onChange={(event) => setQuestion(event.target.value)} />
            <Button className="mt-3" variant="paper">{t('action.search')}</Button>
            {answer ? (
              <div className="mt-3 text-sm">
                <p>{answer.text || answer.error?.message}</p>
                {(answer.citations ?? []).map((citation: any) => (
                  <p key={citation.section} className="mt-2 text-tide">{citation.documentTitle} § {citation.section}</p>
                ))}
              </div>
            ) : null}
          </form>
        </aside>
      </main>
    </div>
  )
}
