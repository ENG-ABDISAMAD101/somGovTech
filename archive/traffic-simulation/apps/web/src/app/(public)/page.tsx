'use client'

import dynamic from 'next/dynamic'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Box, Crosshair, Layers, LocateFixed, MapPinned, Menu, Navigation, Orbit, TriangleAlert, X } from 'lucide-react'
import { SourceBadge } from '@somgov/ui'
import { useI18n } from '@/lib/i18n'
import saved from '@/lib/road-shapes.json'
import { MapSkeleton } from '@/components/map-skeleton'
import { CITY_CENTRE, LEVEL_COLOR, LEVEL_SPEED, metres, pathLength, type Incident, type Level, type LngLat, type Road } from '@/components/city-traffic-map'

const CityTrafficMap = dynamic(() => import('@/components/city-traffic-map'), { ssr: false, loading: () => <MapSkeleton /> })
const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000'
const SHAPES_KEY = 'somgov-road-shapes-2'
/** A device fix rougher than this cannot say which street the visitor is on */
const ROUGH_METRES = 100

const WORDS = {
  en: { map: 'Live map', roads: 'Roads', route: 'Directions', ask: 'Ask', signIn: 'Sign in', dashboard: 'Dashboard', locate: 'My location', pick: 'Set on map', picking: 'Tap the map where you are', you: 'You are here', glow: 'Traffic glow', tour: '3D tour', satellite: 'Satellite', updated: 'Updated', length: 'Length', speed: 'Est. speed', time: 'Est. travel time', score: 'Jam score', district: 'District', away: 'From you', estimate: 'Estimates from simulated traffic levels, not measurements.', go: 'Show route', from: 'From', to: 'To', centre: 'City centre', mine: 'My location', alerts: 'Alerts', none: 'No open alerts.', offline: 'Traffic data is unavailable.', retry: 'Retry', outside: 'You are outside Mogadishu, so your marker is off the city map.', denied: 'Location is off. Use “Set on map” instead.', askTitle: 'Show your exact location', askText: 'Allow location access to see where you are on the map.', allow: 'Allow location', later: 'Not now', finding: 'Finding you…', near: 'You are near', rough: 'Approximate position only', roughText: 'This device cannot find your exact street.', unavailable: 'Your device could not give a position. Turn on Location in your device settings, then tap “My location”.', insecure: 'The browser only shares location on a secure (https) address or on localhost.', blocked: 'Location is blocked. Allow it from the icon beside the address bar, then tap “My location”.' },
  so: { map: 'Khariidadda', roads: 'Waddooyinka', route: 'Jihada', ask: 'Weydii', signIn: 'Gal', dashboard: 'Guddiga', locate: 'Goobtayda', pick: 'Khariidadda ka dooro', picking: 'Taabo meesha aad joogto', you: 'Halkan baad joogtaa', glow: 'Midabka jaamka', tour: 'Wareeg 3D', satellite: 'Dayax-gacmeed', updated: 'La cusbooneysiiyay', length: 'Dhererka', speed: 'Xawaaraha qiyaasta', time: 'Waqtiga qiyaasta', score: 'Heerka jaamka', district: 'Degmo', away: 'Adiga kaa jira', estimate: 'Qiyaaso ka yimid xog la mala-awaalay, maaha cabbir.', go: 'Tus waddada', from: 'Ka', to: 'Ilaa', centre: 'Bartamaha magaalada', mine: 'Goobtayda', alerts: 'Digniino', none: 'Digniin furan ma jirto.', offline: 'Xogta taraafikada lama heli karo.', retry: 'Isku day', outside: 'Muqdisho kama tihid, marka calaamaddaadu kama muuqato magaalada.', denied: 'Goobta waa xiran tahay. Isticmaal “Khariidadda ka dooro”.', askTitle: 'Tus goobtaada saxda ah', askText: 'Oggolow goobta si aad khariidadda ugu aragto meesha aad joogto.', allow: 'Oggolow goobta', later: 'Hadda maya', finding: 'Waa lagu raadinayaa…', near: 'Waxaad u dhowdahay', rough: 'Goob qiyaas ah oo keliya', roughText: 'Qalabkani ma heli karo waddadaada saxda ah.', unavailable: 'Qalabkaagu ma bixin goobta. Ka shid Location goobaha qalabka, kadibna taabo “Goobtayda”.', insecure: 'Browser-ku goobta wuxuu wadaagaa oo keliya cinwaan ammaan ah (https) ama localhost.', blocked: 'Goobta waa la xannibay. Ka oggolow astaanta ku ag taal cinwaanka, kadibna taabo “Goobtayda”.' },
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
  const { t, locale } = useI18n()
  const w = WORDS[locale === 'so' ? 'so' : 'en']

  const [segments, setSegments] = useState<Segment[] | null>(null)
  const [shapes, setShapes] = useState<Record<string, LngLat[]>>({})
  const [incidents, setIncidents] = useState<Incident[]>([])
  const [offline, setOffline] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [panel, setPanel] = useState<'roads' | 'route' | 'alerts' | null>(null)
  const [ask, setAsk] = useState(false)
  const [finding, setFinding] = useState(false)
  // Metres of uncertainty the device reports for its position
  const [accuracy, setAccuracy] = useState<number | null>(null)
  const watch = useRef<number | null>(null)
  const [place, setPlace] = useState('')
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

  const load = useCallback(async () => {
    try {
      const response = await fetch(`${API}/public/traffic`)
      if (!response.ok) throw new Error(String(response.status))
      const body = await response.json()
      setSegments(body.segments)
      setIncidents(body.alerts)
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

  const distanceTo = useCallback((road: Road) => (you ? Math.min(...road.path.map((p) => metres(p, you))) : null), [you])

  // With nothing chosen, describe the road nearest to the visitor, else the worst jam
  const current = useMemo(() => {
    const chosen = roads.find((road) => road.id === selected)
    if (chosen) return chosen
    if (you && inCity(you)) return [...roads].sort((a, b) => distanceTo(a)! - distanceTo(b)!)[0]
    return [...roads].sort((a, b) => LEVEL_SPEED[a.level] - LEVEL_SPEED[b.level])[0]
  }, [roads, selected, you, distanceTo])

  const stopWatching = useCallback(() => {
    if (watch.current !== null) navigator.geolocation.clearWatch(watch.current)
    watch.current = null
    setFinding(false)
  }, [])

  /** Asks the browser for the position and keeps following it, so the fix sharpens over time */
  const locate = useCallback(() => {
    setAsk(false)
    if (!window.isSecureContext) return setNote(w.insecure)
    if (!navigator.geolocation) return setNote(w.unavailable)
    stopWatching()
    setFinding(true)
    setNote('')
    let best: number | null = null
    const follow = (precise: boolean) => {
      watch.current = navigator.geolocation.watchPosition(
        (position) => {
          const at: LngLat = [position.coords.longitude, position.coords.latitude]
          const off = position.coords.accuracy
          setFinding(false)
          setNote('')
          setYou(at)
          setAccuracy(off)
          // Move the camera on the first fix, and again only when the fix is much sharper
          if (best === null || off < best / 2) {
            best = off
            setSelected(null)
            setFocus({ at, zoom: off > 1000 ? 14 : off > ROUGH_METRES ? 15 : 17 })
          }
        },
        (error) => {
          // A passing error after a fix keeps the last known position
          if (error.code !== error.PERMISSION_DENIED && best !== null) return
          stopWatching()
          if (error.code === error.PERMISSION_DENIED) return setNote(w.blocked)
          // Laptops often have no GPS: try once more with the network position
          if (precise) {
            setFinding(true)
            return follow(false)
          }
          setNote(w.unavailable)
        },
        { enableHighAccuracy: precise, timeout: precise ? 12_000 : 30_000, maximumAge: precise ? 0 : 300_000 },
      )
    }
    follow(true)
  }, [stopWatching, w.blocked, w.insecure, w.unavailable])

  useEffect(() => {
    // Already allowed: show the position. Otherwise explain first, then let the browser ask.
    if (!navigator.permissions) setAsk(true)
    else {
      void navigator.permissions.query({ name: 'geolocation' }).then((state) => {
        if (state.state === 'granted') locate()
        else if (state.state === 'prompt') setAsk(true)
        else setNote(w.blocked)
      }, () => setAsk(true))
    }
    return stopWatching
    // Once, when the page opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function pick(at: LngLat) {
    stopWatching()
    setPlace('')
    setAccuracy(null)
    setAsk(false)
    setYou(at)
    setPicking(false)
    setNote('')
    setSelected(null)
    setFocus({ at, zoom: 17 })
  }

  const select = useCallback((id: string) => setSelected(id), [])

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

  const rough = accuracy !== null && accuracy > ROUGH_METRES
  const level = (value: Level) => (value === 'GRAY' ? '—' : t(`status.congestion.${value}`))
  const tool = `flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-xl text-center text-[10px] font-medium leading-tight transition sm:w-[76px] sm:flex-none sm:text-[11px]`
  const card = 'border border-black/5 bg-white/95 shadow-[0_10px_40px_rgba(0,0,0,0.18)] backdrop-blur'
  const sections = [['roads', w.roads], ['route', w.route], ['alerts', w.alerts]] as const

  return (
    <div className="h-[100dvh] overflow-hidden bg-white text-neutral-900">
      <main className="relative h-full">
        <CityTrafficMap
          roads={roads}
          incidents={incidents}
          selected={current?.id ?? null}
          onSelect={select}
          you={you}
          youRadius={rough ? accuracy : null}
          youLabel={rough ? w.rough : w.you}
          onPlace={setPlace}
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

        <div className={`absolute left-16 right-3 top-3 z-20 flex gap-0.5 rounded-2xl p-1.5 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 sm:gap-1 ${card}`}>
          {[
            { label: w.locate, icon: LocateFixed, on: false, run: locate },
            { label: w.pick, icon: Crosshair, on: picking, run: () => setPicking((v) => !v) },
            { label: w.satellite, icon: MapPinned, on: satellite, run: () => setSatellite((v) => !v) },
            { label: threeD ? '3D' : '2D', icon: Box, on: threeD, run: () => setThreeD((v) => !v) },
            { label: w.glow, icon: Layers, on: glow, run: () => setGlow((v) => !v) },
            { label: w.tour, icon: Orbit, on: tour, run: () => setTour((v) => !v) },
          ].map((item) => (
            <button key={item.icon.displayName} type="button" onClick={item.run} aria-pressed={item.on} className={`${tool} ${item.on ? 'bg-neutral-900 text-white' : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900'}`}>
              <item.icon className="h-5 w-5" strokeWidth={1.75} />
              <span className="max-w-full px-0.5 sm:truncate sm:px-1">{item.label}</span>
            </button>
          ))}
        </div>

        {picking || note || offline ? (
          <div className="absolute left-1/2 top-24 z-20 flex w-max max-w-[90%] -translate-x-1/2 items-center gap-3 rounded-full bg-white px-4 py-2 text-[12.5px] font-medium text-black shadow-xl">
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
          className={`absolute left-3 top-3 z-20 flex h-11 w-11 items-center justify-center rounded-2xl text-neutral-900 ${card}`}
        >
          {panel ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          {!panel && incidents.length ? <span className="absolute -right-1 -top-1 h-3 w-3 rounded-full border-2 border-white bg-[#ff1f3d]" /> : null}
        </button>

        {panel ? (
          <aside className={`menu-pop absolute bottom-3 left-3 top-20 z-20 w-[min(300px,calc(100%-1.5rem))] overflow-y-auto rounded-2xl p-3 ${card}`}>
            <nav className="mb-3 flex gap-1 rounded-xl bg-neutral-100 p-1">
              {sections.map(([id, label]) => (
                <button key={id} type="button" onClick={() => setPanel(id)} aria-pressed={panel === id} className={`h-8 flex-1 truncate rounded-lg px-1 text-[12px] font-medium transition ${panel === id ? 'bg-white text-neutral-900 shadow-sm' : 'text-neutral-500 hover:text-neutral-900'}`}>
                  {label}
                  {id === 'alerts' && incidents.length ? <span className="ml-1 rounded-full bg-[#ff1f3d] px-1.5 text-[10px] font-bold text-white">{incidents.length}</span> : null}
                </button>
              ))}
            </nav>
            {panel === 'roads' ? (
              <ul className="space-y-1">
                {!segments && !offline ? [0, 1, 2, 3, 4, 5].map((i) => <li key={i} className="skeleton h-12 rounded-xl" />) : null}
                {[...roads].sort((a, b) => LEVEL_SPEED[a.level] - LEVEL_SPEED[b.level]).map((road) => (
                  <li key={road.id}>
                    <button type="button" onClick={() => show(road)} className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition ${current?.id === road.id ? 'bg-neutral-100' : 'hover:bg-neutral-50'}`}>
                      <span className="h-8 w-1.5 shrink-0 rounded-full" style={{ background: LEVEL_COLOR[road.level] }} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium">{road.name}</span>
                        <span className="block text-[11px] text-neutral-500">{road.district} · {level(road.level)}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : panel === 'route' ? (
              <div className="space-y-3 text-[13px]">
                <p className="text-neutral-500">{w.from}: <span className="font-medium text-neutral-900">{you && inCity(you) ? w.mine : w.centre}</span></p>
                <label className="block text-neutral-500">
                  {w.to}
                  <select value={destination} onChange={(event) => { setDestination(event.target.value); setRoute(null) }} className="mt-1 h-10 w-full rounded-xl border border-neutral-200 bg-white px-3 text-neutral-900 outline-none focus:border-neutral-900">
                    <option value="">—</option>
                    {roads.map((road) => <option key={road.id} value={road.id}>{road.name}</option>)}
                  </select>
                </label>
                <button type="button" disabled={!destination} onClick={() => void findRoute()} className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-neutral-900 font-semibold text-white transition disabled:opacity-40">
                  <Navigation className="h-4 w-4" /> {w.go}
                </button>
                {route ? <p className="rounded-xl bg-neutral-100 px-3 py-2">{route.text}</p> : null}
              </div>
            ) : (
              <ul className="space-y-2 text-[13px]">
                {incidents.map((incident: Incident & { source?: string; validation?: string }) => (
                  <li key={incident.id}>
                    <button type="button" onClick={() => incident.coordinates && setFocus({ at: incident.coordinates as LngLat, zoom: 15.5 })} className="w-full rounded-xl bg-neutral-100 px-3 py-2 text-left hover:bg-neutral-200">
                      <span className="block font-medium">{incident.note}</span>
                      <span className="mt-1 flex items-center gap-2 text-[11px] text-neutral-500">{incident.validation} <SourceBadge light source={(incident.source || 'simulated') as 'simulated'} /></span>
                    </button>
                  </li>
                ))}
                {!incidents.length ? <li className="px-3 py-6 text-center text-neutral-500">{w.none}</li> : null}
              </ul>
            )}
          </aside>
        ) : null}

        {ask && !panel ? (
          <div className={`menu-pop absolute bottom-16 left-1/2 z-30 w-[min(340px,calc(100%-1.5rem))] -translate-x-1/2 rounded-3xl p-5 text-center ${card}`}>
            <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-neutral-900 text-white"><LocateFixed className="h-6 w-6" /></span>
            <p className="mt-3 text-[16px] font-semibold">{w.askTitle}</p>
            <p className="mt-1 text-[12.5px] text-neutral-500">{w.askText}</p>
            <button type="button" onClick={locate} className="mt-4 h-11 w-full rounded-xl bg-neutral-900 text-[13.5px] font-semibold text-white">{w.allow}</button>
            <button type="button" onClick={() => setAsk(false)} className="mt-1 h-9 w-full rounded-xl text-[12.5px] font-medium text-neutral-500 hover:bg-neutral-100">{w.later}</button>
          </div>
        ) : null}

        {/* Data label, and the visitor's position once it is known */}
        <div className={`absolute bottom-3 left-3 right-14 z-10 flex flex-wrap items-center gap-2 ${panel ? 'hidden md:left-[324px] md:flex' : ''}`}>
          <span className={`flex h-9 items-center rounded-xl px-2 ${card}`}><SourceBadge light source="simulated" /></span>
          {finding || you ? (
            <span className={`flex min-h-12 min-w-0 items-center gap-2.5 rounded-2xl px-3.5 py-2 ${card}`}>
              <LocateFixed className={`h-5 w-5 shrink-0 ${finding ? 'animate-pulse' : ''}`} />
              {finding || !you ? (
                <span className="text-[13px] font-medium">{w.finding}</span>
              ) : (
                <span className="min-w-0 leading-tight">
                  <span className="block text-[13.5px] font-semibold">{rough ? w.rough : place ? `${w.near} ${place}` : w.you}</span>
                  {rough ? <span className="block text-[11.5px] text-neutral-500">{w.roughText}</span> : null}
                  <span className="block text-[11.5px] tabular-nums text-neutral-500">
                    {`${you[1].toFixed(6)}, ${you[0].toFixed(6)}${accuracy === null ? '' : ` · ±${accuracy < 1000 ? `${Math.round(accuracy)} m` : `${(accuracy / 1000).toFixed(1)} km`}`}`}
                  </span>
                </span>
              )}
            </span>
          ) : null}
        </div>
      </main>
    </div>
  )
}
