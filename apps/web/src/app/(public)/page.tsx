'use client'

import dynamic from 'next/dynamic'
import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Box, ChevronDown, Crosshair, Layers, LocateFixed, LogIn, MapPinned, Menu, MessageCircle, Navigation, Orbit, RefreshCw, TriangleAlert, User, X } from 'lucide-react'
import { SourceBadge } from '@somgov/ui'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n'
import saved from '@/lib/road-shapes.json'
import { CITY_CENTRE, LEVEL_COLOR, LEVEL_SPEED, metres, pathLength, type Incident, type Level, type LngLat, type Road } from '@/components/city-traffic-map'

const CityTrafficMap = dynamic(() => import('@/components/city-traffic-map'), { ssr: false })
const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000'
const SHAPES_KEY = 'somgov-road-shapes-2'
const LEVELS: Level[] = ['RED', 'ORANGE', 'YELLOW', 'GREEN']

const WORDS = {
  en: { map: 'Live map', roads: 'Roads', route: 'Directions', ask: 'Ask', signIn: 'Sign in', dashboard: 'Dashboard', locate: 'My location', pick: 'Set on map', picking: 'Tap the map where you are', you: 'You are here', glow: 'Traffic glow', tour: '3D tour', satellite: 'Satellite', updated: 'Updated', length: 'Length', speed: 'Est. speed', time: 'Est. travel time', score: 'Jam score', district: 'District', away: 'From you', estimate: 'Estimates from simulated traffic levels, not measurements.', go: 'Show route', from: 'From', to: 'To', centre: 'City centre', mine: 'My location', alerts: 'Alerts', none: 'No open alerts.', offline: 'Traffic data is unavailable.', retry: 'Retry', outside: 'You are outside Mogadishu, so your marker is off the city map.', denied: 'Location is off. Use “Set on map” instead.' },
  so: { map: 'Khariidadda', roads: 'Waddooyinka', route: 'Jihada', ask: 'Weydii', signIn: 'Gal', dashboard: 'Guddiga', locate: 'Goobtayda', pick: 'Khariidadda ka dooro', picking: 'Taabo meesha aad joogto', you: 'Halkan baad joogtaa', glow: 'Midabka jaamka', tour: 'Wareeg 3D', satellite: 'Dayax-gacmeed', updated: 'La cusbooneysiiyay', length: 'Dhererka', speed: 'Xawaaraha qiyaasta', time: 'Waqtiga qiyaasta', score: 'Heerka jaamka', district: 'Degmo', away: 'Adiga kaa jira', estimate: 'Qiyaaso ka yimid xog la mala-awaalay, maaha cabbir.', go: 'Tus waddada', from: 'Ka', to: 'Ilaa', centre: 'Bartamaha magaalada', mine: 'Goobtayda', alerts: 'Digniino', none: 'Digniin furan ma jirto.', offline: 'Xogta taraafikada lama heli karo.', retry: 'Isku day', outside: 'Muqdisho kama tihid, marka calaamaddaadu kama muuqato magaalada.', denied: 'Goobta waa xiran tahay. Isticmaal “Khariidadda ka dooro”.' },
}

type Segment = { id: string; name: string; district?: string; congestion?: Level; score?: number | null; source?: string; geometry: { coordinates: LngLat[] } }

/**
 * The stored roads are a few rough points each. This asks the public OpenStreetMap router for
 * the street shape between the two ends (never the visitor's location) and keeps it. The middle
 * points are left out: they sit off the road, and passing through them made the line zigzag.
 */
async function streetShape(points: LngLat[]): Promise<LngLat[]> {
  const key = JSON.stringify(points)
  let cache: Record<string, LngLat[]> = {}
  try {
    cache = JSON.parse(localStorage.getItem(SHAPES_KEY) || '{}')
  } catch {
    cache = {}
  }
  if (cache[key]) return cache[key]
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${points[0]!.join(',')};${points[points.length - 1]!.join(',')}?overview=full&geometries=geojson`
    const body = await (await fetch(url, { signal: AbortSignal.timeout(8000) })).json()
    const shape: LngLat[] | undefined = body.routes?.[0]?.geometry?.coordinates
    // A long detour means the router went a different way; the stored line is truer then
    if (!shape || pathLength(shape) > pathLength(points) * 1.6) return points
    cache = JSON.parse(localStorage.getItem(SHAPES_KEY) || '{}')
    cache[key] = shape
    localStorage.setItem(SHAPES_KEY, JSON.stringify(cache))
    return shape
  } catch {
    return points
  }
}

/** Real street lines from OpenStreetMap for the roads whose street could be identified */
const SAVED = saved.roads as unknown as Record<string, { path: LngLat[] } | undefined>

const inCity = ([lng, lat]: LngLat) => lng > 45.2 && lng < 45.45 && lat > 1.95 && lat < 2.17

export default function PublicHome() {
  const { t, locale, setLocale } = useI18n()
  const { user } = useAuth()
  const w = WORDS[locale === 'so' ? 'so' : 'en']

  const [segments, setSegments] = useState<Segment[] | null>(null)
  const [shapes, setShapes] = useState<Record<string, LngLat[]>>({})
  const [incidents, setIncidents] = useState<Incident[]>([])
  const [offline, setOffline] = useState(false)
  const [updatedAt, setUpdatedAt] = useState('')
  const [hidden, setHidden] = useState<Level[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [panel, setPanel] = useState<'roads' | 'route' | 'alerts' | null>(null)
  const [stats, setStats] = useState(true)
  const [you, setYou] = useState<LngLat | null>(null)
  const [note, setNote] = useState('')
  const [picking, setPicking] = useState(false)
  const [focus, setFocus] = useState<{ at: LngLat; zoom?: number } | null>(null)
  const [satellite, setSatellite] = useState(true)
  const [threeD, setThreeD] = useState(true)
  const [glow, setGlow] = useState(true)
  const [tour, setTour] = useState(false)
  const [destination, setDestination] = useState('')
  const [route, setRoute] = useState<{ path: LngLat[]; text: string } | null>(null)
  const manual = useRef(false)

  const load = useCallback(async () => {
    try {
      const response = await fetch(`${API}/public/traffic`)
      if (!response.ok) throw new Error(String(response.status))
      const body = await response.json()
      setSegments(body.segments)
      setIncidents(body.alerts)
      setUpdatedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))
      setOffline(false)
    } catch {
      setOffline(true)
    }
  }, [])

  useEffect(() => {
    void load()
    const timer = window.setInterval(load, 30_000)
    return () => window.clearInterval(timer)
  }, [load])

  // Street shapes arrive one at a time; each road shows its stored line until then
  const geometryKey = JSON.stringify(segments?.map((s) => [s.id, s.geometry.coordinates, s.name]) ?? [])
  useEffect(() => {
    let cancelled = false
    void (async () => {
      for (const [id, points, name] of JSON.parse(geometryKey) as Array<[string, LngLat[], string]>) {
        const street = SAVED[name]?.path
        // A saved street needs no request; the router is only for the other roads
        const shape = street && street.length > 3 ? street : await streetShape(points)
        if (cancelled) return
        setShapes((current) => ({ ...current, [id]: shape }))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [geometryKey])

  const roads: Road[] = useMemo(
    () =>
      (segments ?? []).map((s) => ({
        id: s.id,
        name: s.name,
        district: s.district,
        level: s.congestion ?? 'GRAY',
        source: s.source || 'simulated',
        path: shapes[s.id] ?? s.geometry.coordinates,
      })),
    [segments, shapes],
  )
  const shown = useMemo(() => roads.filter((road) => !hidden.includes(road.level)), [roads, hidden])

  const distanceTo = useCallback((road: Road) => (you ? Math.min(...road.path.map((p) => metres(p, you))) : null), [you])

  // With nothing chosen, describe the road nearest to the visitor, else the worst jam
  const current = useMemo(() => {
    const chosen = roads.find((road) => road.id === selected)
    if (chosen) return chosen
    if (you && inCity(you)) return [...roads].sort((a, b) => distanceTo(a)! - distanceTo(b)!)[0]
    return [...roads].sort((a, b) => LEVEL_SPEED[a.level] - LEVEL_SPEED[b.level])[0]
  }, [roads, selected, you, distanceTo])

  const locate = useCallback(
    (fly: boolean) => {
      if (!navigator.geolocation) return setNote(w.denied)
      navigator.geolocation.getCurrentPosition(
        (position) => {
          if (manual.current && !fly) return
          manual.current = false
          const at: LngLat = [position.coords.longitude, position.coords.latitude]
          setYou(at)
          setNote(inCity(at) ? '' : w.outside)
          if (fly || inCity(at)) setFocus({ at, zoom: 15.5 })
        },
        () => setNote(w.denied),
        { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
      )
    },
    [w.denied, w.outside],
  )

  useEffect(() => {
    locate(false)
    // Ask once, when the page opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function pick(at: LngLat) {
    manual.current = true
    setYou(at)
    setPicking(false)
    setNote('')
    setSelected(null)
    setFocus({ at, zoom: 15.5 })
  }

  const select = useCallback((id: string) => {
    setSelected(id)
    setStats(true)
  }, [])

  function show(road: Road) {
    select(road.id)
    setFocus({ at: road.path[Math.floor(road.path.length / 2)]!, zoom: 15 })
    if (window.innerWidth < 768) setPanel(null)
  }

  async function findRoute() {
    const target = roads.find((road) => road.id === destination)
    if (!target) return
    const origin = you && inCity(you) ? you : CITY_CENTRE
    const end = target.path[Math.floor(target.path.length / 2)]!
    try {
      const body = await (
        await fetch(`${API}/public/route`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ origin, destination: end }) })
      ).json()
      setRoute({ path: body.coordinates, text: `${body.distanceKm.toFixed(1)} km · ${body.engine} · ${body.source}` })
      setFocus({ at: origin, zoom: 14 })
    } catch {
      setRoute({ path: [], text: w.offline })
    }
  }

  const initials = user?.name ? user.name.split(/\s+/).slice(0, 2).map((part: string) => part[0]?.toUpperCase()).join('') : null
  const count = (level: Level) => roads.filter((road) => road.level === level).length
  const km = current ? pathLength(current.path) / 1000 : 0
  const away = current ? distanceTo(current) : null
  const level = (value: Level) => (value === 'GRAY' ? '—' : t(`status.congestion.${value}`))
  const chip = 'flex h-9 shrink-0 items-center gap-2 rounded-lg px-2.5 sm:px-3 text-[12.5px] font-medium transition'
  const tab = (active: boolean) => `${chip} ${active ? 'bg-white text-black' : 'text-white/75 hover:bg-white/10 hover:text-white'}`
  const tool = `flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-xl text-center text-[10px] leading-tight transition sm:w-20 sm:flex-none sm:text-[11px]`

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-black text-white">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-white/10 px-3 py-2 sm:h-14 sm:flex-nowrap sm:overflow-x-auto sm:py-0">
        <span className="mr-2 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-white text-[12px] font-bold text-black">SG</span>
        {/* On phones the tabs take their own row so the language, Ask and sign-in buttons stay on screen */}
        <nav className="order-last flex w-full justify-between gap-1 sm:order-none sm:w-auto sm:justify-start sm:gap-2">
        <button type="button" className={tab(!panel)} onClick={() => setPanel(null)}>{w.map}</button>
        <button type="button" className={tab(panel === 'roads')} onClick={() => setPanel(panel === 'roads' ? null : 'roads')}>{w.roads}</button>
        <button type="button" className={tab(panel === 'route')} onClick={() => setPanel(panel === 'route' ? null : 'route')}>{w.route}</button>
        <button type="button" className={tab(panel === 'alerts')} onClick={() => setPanel(panel === 'alerts' ? null : 'alerts')}>
          {w.alerts}
          {incidents.length ? <span className="rounded-full bg-[#ff1f3d] px-1.5 text-[10px] font-bold text-white">{incidents.length}</span> : null}
        </button>
        </nav>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <button type="button" className={tab(false)} onClick={() => setLocale(locale === 'en' ? 'so' : 'en')}>{locale === 'en' ? 'SO' : 'EN'}</button>
          <Link href="/ask" className={tab(false)}><MessageCircle className="h-4 w-4" /><span className="hidden sm:inline">{w.ask}</span></Link>
          <Link href={user ? '/command' : '/login'} className={`${chip} bg-white text-black hover:bg-white/90`}>
            {user ? <User className="h-4 w-4" /> : <LogIn className="h-4 w-4" />}
            <span className="hidden sm:inline">{user ? w.dashboard : w.signIn}</span>
          </Link>
        </div>
      </header>

      <div className="flex shrink-0 items-center gap-1 border-b border-white/10 bg-[#0d0d0d] px-1.5 py-2 sm:gap-2 sm:overflow-x-auto sm:px-3">
        {[
          { label: w.locate, icon: LocateFixed, on: false, run: () => locate(true) },
          { label: w.pick, icon: Crosshair, on: picking, run: () => setPicking((v) => !v) },
          { label: w.satellite, icon: MapPinned, on: satellite, run: () => setSatellite((v) => !v) },
          { label: threeD ? '3D' : '2D', icon: Box, on: threeD, run: () => setThreeD((v) => !v) },
          { label: w.glow, icon: Layers, on: glow, run: () => setGlow((v) => !v) },
          { label: w.tour, icon: Orbit, on: tour, run: () => setTour((v) => !v) },
        ].map((item) => (
          <button key={item.icon.displayName} type="button" onClick={item.run} aria-pressed={item.on} className={`${tool} ${item.on ? 'bg-white text-black' : 'text-white/75 hover:bg-white/10'}`}>
            <item.icon className="h-5 w-5" strokeWidth={1.75} />
            <span className="max-w-full px-0.5 sm:truncate sm:px-1">{item.label}</span>
          </button>
        ))}
      </div>

      <main className="relative min-h-0 flex-1">
        <CityTrafficMap
          roads={shown}
          incidents={incidents}
          selected={current?.id ?? null}
          onSelect={select}
          you={you}
          youInitials={initials}
          youLabel={w.you}
          routePath={route?.path ?? []}
          satellite={satellite}
          threeD={threeD}
          glow={glow}
          focus={focus}
          picking={picking}
          onPick={pick}
          tour={tour}
          onTourEnd={() => setTour(false)}
        />

        {/* Legend: tap a level to hide or show those roads */}
        <div className="absolute right-3 top-3 z-10 max-w-[calc(100%-1.5rem)] rounded-2xl border border-white/10 bg-black/80 p-3 backdrop-blur">
          <div className="flex flex-wrap justify-end gap-1.5">
            {LEVELS.map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => setHidden((list) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]))}
                aria-pressed={!hidden.includes(item)}
                className="rounded-md px-2.5 py-1.5 text-[11.5px] font-bold text-black transition"
                style={{ background: LEVEL_COLOR[item], opacity: hidden.includes(item) ? 0.3 : 1 }}
              >
                {level(item)} {segments ? count(item) : ''}
              </button>
            ))}
          </div>
          <div className="mt-2 flex items-center justify-between gap-3 text-[11.5px] text-white/70">
            <span>{w.updated}: {updatedAt || '—'}</span>
            <button type="button" onClick={() => void load()} aria-label="Refresh" className="rounded-md p-1 hover:bg-white/10">
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
            <SourceBadge source="simulated" />
          </div>
        </div>

        {picking || note || offline ? (
          <div className="absolute left-1/2 top-28 z-20 flex w-max max-w-[90%] -translate-x-1/2 items-center gap-3 rounded-full bg-white px-4 py-2 text-[12.5px] font-medium text-black shadow-xl md:top-3">
            {offline ? <TriangleAlert className="h-4 w-4 text-[#e11d48]" /> : null}
            {picking ? w.picking : offline ? w.offline : note}
            {offline ? (
              <button type="button" className="font-bold underline" onClick={() => void load()}>{w.retry}</button>
            ) : !picking ? (
              <button type="button" aria-label="Dismiss" onClick={() => setNote('')}><X className="h-3.5 w-3.5" /></button>
            ) : null}
          </div>
        ) : null}

        <button
          type="button"
          onClick={() => setPanel(panel ? null : 'roads')}
          aria-label={w.roads}
          className="absolute left-3 top-3 z-20 flex h-10 w-10 items-center justify-center rounded-xl bg-white text-black shadow-lg"
        >
          {panel ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>

        {panel ? (
          <aside className="menu-pop absolute bottom-3 left-3 top-16 z-20 w-[min(300px,calc(100%-1.5rem))] overflow-y-auto rounded-2xl border border-white/10 bg-black/90 p-3 backdrop-blur">
            {panel === 'roads' ? (
              <ul className="space-y-1">
                {!segments && !offline ? [0, 1, 2, 3, 4, 5].map((i) => <li key={i} className="skeleton-dark h-12 rounded-xl" />) : null}
                {[...shown].sort((a, b) => LEVEL_SPEED[a.level] - LEVEL_SPEED[b.level]).map((road) => (
                  <li key={road.id}>
                    <button type="button" onClick={() => show(road)} className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition ${current?.id === road.id ? 'bg-white/15' : 'hover:bg-white/10'}`}>
                      <span className="h-8 w-1.5 shrink-0 rounded-full" style={{ background: LEVEL_COLOR[road.level] }} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium">{road.name}</span>
                        <span className="block text-[11px] text-white/50">{road.district} · {level(road.level)}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : panel === 'route' ? (
              <div className="space-y-3 text-[13px]">
                <p className="text-white/60">{w.from}: <span className="font-medium text-white">{you && inCity(you) ? w.mine : w.centre}</span></p>
                <label className="block text-white/60">
                  {w.to}
                  <select value={destination} onChange={(event) => { setDestination(event.target.value); setRoute(null) }} className="mt-1 h-10 w-full rounded-xl border border-white/15 bg-[#141414] px-3 text-white outline-none focus:border-white">
                    <option value="">—</option>
                    {roads.map((road) => <option key={road.id} value={road.id}>{road.name}</option>)}
                  </select>
                </label>
                <button type="button" disabled={!destination} onClick={() => void findRoute()} className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-white font-semibold text-black transition disabled:opacity-40">
                  <Navigation className="h-4 w-4" /> {w.go}
                </button>
                {route ? <p className="rounded-xl bg-white/10 px-3 py-2">{route.text}</p> : null}
              </div>
            ) : (
              <ul className="space-y-2 text-[13px]">
                {incidents.map((incident: Incident & { source?: string; validation?: string }) => (
                  <li key={incident.id}>
                    <button type="button" onClick={() => incident.coordinates && setFocus({ at: incident.coordinates as LngLat, zoom: 15.5 })} className="w-full rounded-xl bg-white/10 px-3 py-2 text-left hover:bg-white/15">
                      <span className="block font-medium">{incident.note}</span>
                      <span className="mt-1 flex items-center gap-2 text-[11px] text-white/50">{incident.validation} <SourceBadge source={(incident.source || 'simulated') as 'simulated'} /></span>
                    </button>
                  </li>
                ))}
                {!incidents.length ? <li className="px-3 py-6 text-center text-white/50">{w.none}</li> : null}
              </ul>
            )}
          </aside>
        ) : null}

        {/* Details of the chosen road */}
        <section className={`absolute bottom-3 z-10 ${panel ? 'left-3 hidden md:left-[324px] md:block' : 'left-3'} right-14`}>
          <button type="button" onClick={() => setStats((v) => !v)} aria-label="Toggle details" className="mx-auto flex h-6 w-12 items-center justify-center rounded-t-lg bg-black/85">
            <ChevronDown className={`h-4 w-4 transition ${stats ? '' : 'rotate-180'}`} />
          </button>
          {stats ? (
            <div className="rounded-2xl border border-white/10 bg-black/85 p-3 backdrop-blur">
              {current ? (
                <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                  <div className="flex items-center gap-3">
                    <span className="rounded-lg px-3 py-2 text-[12px] font-bold text-black" style={{ background: LEVEL_COLOR[current.level] }}>{level(current.level)}</span>
                    <div>
                      <p className="text-[14px] font-semibold">{current.name}</p>
                      <p className="text-[11.5px] text-white/55">{w.district}: {current.district}</p>
                    </div>
                  </div>
                  {[
                    [w.speed, `${LEVEL_SPEED[current.level]} km/h`],
                    [w.length, `${km.toFixed(1)} km`],
                    [w.time, `${Math.max(1, Math.round((km / LEVEL_SPEED[current.level]) * 60))} min`],
                    ...(away === null || !you || !inCity(you) ? [] : [[w.away, away < 1000 ? `${Math.round(away)} m` : `${(away / 1000).toFixed(1)} km`]]),
                  ].map(([label, value]) => (
                    <div key={label} className="min-w-[96px] flex-1 border-l border-white/15 pl-3">
                      <p className="text-[11px] text-white/55">{label}</p>
                      <p className="text-xl font-semibold tabular-nums">{value}</p>
                    </div>
                  ))}
                  <p className="w-full text-[10.5px] text-white/40">{w.estimate} © OpenStreetMap</p>
                </div>
              ) : (
                <div className="flex gap-4">
                  {[0, 1, 2, 3].map((i) => <div key={i} className="skeleton-dark h-12 flex-1 rounded-xl" />)}
                </div>
              )}
            </div>
          ) : null}
        </section>
      </main>
    </div>
  )
}
