'use client'

import { useEffect, useRef, useState } from 'react'
import maplibregl, { type GeoJSONSource, type Map } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { MapSkeleton } from '@/components/map-skeleton'

export type Level = 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' | 'GRAY'
export type LngLat = [number, number]
export type Road = { id: string; name: string; district?: string; level: Level; source: string; path: LngLat[] }
export type Incident = { id: string; note?: string; coordinates?: number[] | null }

export const LEVEL_COLOR: Record<Level, string> = {
  GREEN: '#00e676',
  YELLOW: '#ffe600',
  ORANGE: '#ff8a00',
  RED: '#ff1f3d',
  GRAY: '#9ca3af',
}
/** Typical speed for each level, km/h. Used only for figures labelled as simulated estimates. */
export const LEVEL_SPEED: Record<Level, number> = { GREEN: 40, YELLOW: 26, ORANGE: 16, RED: 7, GRAY: 30 }
const CARS: Record<Level, number> = { GREEN: 4, YELLOW: 7, ORANGE: 11, RED: 16, GRAY: 3 }

export const CITY_CENTRE: LngLat = [45.3182, 2.0469]

export function metres(a: number[], b: number[]) {
  const k = 111_320
  return Math.hypot((a[0]! - b[0]!) * k * Math.cos((a[1]! * Math.PI) / 180), (a[1]! - b[1]!) * k)
}

export function pathLength(path: LngLat[]) {
  return path.reduce((sum, point, i) => (i ? sum + metres(path[i - 1]!, point) : 0), 0)
}

/** The point a given distance along a road */
export function along(path: LngLat[], distance: number): LngLat {
  for (let i = 1; i < path.length; i++) {
    const span = metres(path[i - 1]!, path[i]!)
    if (distance <= span && span > 0) {
      const f = distance / span
      const [a, b] = [path[i - 1]!, path[i]!]
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]
    }
    distance -= span
  }
  return path[path.length - 1]!
}

/** Height of the 3D jam wall for each level, metres */
const WALL: Record<Level, number> = { GREEN: 3, YELLOW: 14, ORANGE: 24, RED: 38, GRAY: 2 }

/** A flat rectangle on the ground running from a to b, `width` metres across */
function slab(a: LngLat, b: LngLat, width: number, shift = 0): LngLat[] {
  const k = 111_320
  const cos = Math.cos((a[1] * Math.PI) / 180)
  const dx = (b[0] - a[0]) * k * cos
  const dy = (b[1] - a[1]) * k
  const length = Math.hypot(dx, dy) || 1
  const ox = ((-dy / length) * width) / 2 / (k * cos)
  const oy = ((dx / length) * width) / 2 / k
  // `shift` moves the whole rectangle to the right of the direction of travel
  const sx = ((dy / length) * shift) / (k * cos)
  const sy = ((-dx / length) * shift) / k
  const corner = (p: LngLat, side: number): LngLat => [p[0] + sx + side * ox, p[1] + sy + side * oy]
  return [corner(a, 1), corner(b, 1), corner(b, -1), corner(a, -1), corner(a, 1)]
}

const block = (ring: LngLat[], colour: string, height: number, base = 0) => ({
  type: 'Feature' as const,
  properties: { colour, height, base },
  geometry: { type: 'Polygon' as const, coordinates: [ring] },
})

const walls = (roads: Road[]) => ({
  type: 'FeatureCollection' as const,
  features: roads.flatMap((road) =>
    road.path.slice(1).map((point, i) => block(slab(road.path[i]!, point, 2.5), LEVEL_COLOR[road.level], WALL[road.level])),
  ),
})

const lines = (roads: Road[], selected: string | null) => ({
  type: 'FeatureCollection' as const,
  features: roads.map((road) => ({
    type: 'Feature' as const,
    properties: { id: road.id, colour: LEVEL_COLOR[road.level], selected: road.id === selected },
    geometry: { type: 'LineString' as const, coordinates: road.path },
  })),
})

const line = (coordinates: LngLat[]) => ({
  type: 'FeatureCollection' as const,
  features: coordinates.length > 1 ? [{ type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates } }] : [],
})

function tag(colour: string, text: string, onClick: () => void) {
  const node = document.createElement('button')
  node.type = 'button'
  node.className = 'road-tag'
  const dot = document.createElement('span')
  dot.style.background = colour
  node.append(dot, document.createTextNode(text))
  node.onclick = (event) => {
    event.stopPropagation()
    onClick()
  }
  return node
}

function avatar(label: string) {
  const node = document.createElement('div')
  node.className = 'you-marker'
  const face = document.createElement('div')
  face.className = 'you-face'
  // A plain person icon: this page is public, so it never shows an account's initials
  face.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="20" height="20"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6"/></svg>'
  const caption = document.createElement('div')
  caption.className = 'you-label'
  caption.textContent = label
  node.append(face, caption)
  return node
}

/** Many Mogadishu names carry Somali and Arabic together; show the Latin one */
function latinName(properties: Record<string, unknown>) {
  const full = String(properties['name:latin'] || properties.name || '')
  return full.replace(/[\u0600-\u06ff]+/g, '').replace(/\s+/g, ' ').trim() || full
}

/** Distance in metres from a point to the closest part of a line */
function toLine(point: LngLat, path: number[][]) {
  const k = 111_320
  const cos = Math.cos((point[1] * Math.PI) / 180)
  const xy = (p: number[]) => [(p[0]! - point[0]) * k * cos, (p[1]! - point[1]) * k]
  let best = Infinity
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = xy(path[i - 1]!) as [number, number]
    const [bx, by] = xy(path[i]!) as [number, number]
    const span = (bx - ax) ** 2 + (by - ay) ** 2
    const f = span ? Math.max(0, Math.min(1, -(ax * (bx - ax) + ay * (by - ay)) / span)) : 0
    best = Math.min(best, Math.hypot(ax + f * (bx - ax), ay + f * (by - ay)))
  }
  return best
}

/**
 * The street and neighbourhood at a point, read from the map tiles already downloaded,
 * so the visitor's position is not sent to a lookup service.
 */
function placeAt(map: Map, at: LngLat): string {
  let street = ''
  let area = ''
  let streetAway = 250
  let areaAway = 2000
  for (const feature of map.querySourceFeatures('city', { sourceLayer: 'transportation_name' })) {
    const name = latinName(feature.properties)
    const shape = feature.geometry
    if (!name || (shape.type !== 'LineString' && shape.type !== 'MultiLineString')) continue
    for (const path of shape.type === 'LineString' ? [shape.coordinates] : shape.coordinates) {
      const away = toLine(at, path)
      if (away < streetAway) [street, streetAway] = [name, away]
    }
  }
  for (const feature of map.querySourceFeatures('city', { sourceLayer: 'place' })) {
    const name = latinName(feature.properties)
    const shape = feature.geometry
    if (!name || shape.type !== 'Point' || ['city', 'country', 'state'].includes(String(feature.properties.class))) continue
    const away = metres(at, shape.coordinates)
    if (away < areaAway) [area, areaAway] = [name, away]
  }
  return [street, area].filter(Boolean).join(', ')
}

export default function CityTrafficMap({
  roads,
  incidents,
  selected,
  onSelect,
  you,
  youRadius,
  youLabel,
  onPlace,
  routePath,
  satellite,
  threeD,
  glow,
  focus,
  picking,
  onPick,
  tour,
  onTourEnd,
}: {
  roads: Road[]
  incidents: Incident[]
  selected: string | null
  onSelect: (id: string) => void
  you: LngLat | null
  /** Metres of doubt around the position; drawn as a circle when the fix is rough */
  youRadius: number | null
  youLabel: string
  /** Street and neighbourhood at the visitor's position, once the tiles there are loaded */
  onPlace: (name: string) => void
  routePath: LngLat[]
  satellite: boolean
  threeD: boolean
  glow: boolean
  /** Fly here whenever the object changes */
  focus: { at: LngLat; zoom?: number } | null
  picking: boolean
  onPick: (at: LngLat) => void
  tour: boolean
  onTourEnd: () => void
}) {
  const container = useRef<HTMLDivElement>(null)
  // Every map made, for keeping the camera and cleaning up
  const instance = useRef<Map | null>(null)
  // Set only once that map has loaded and has our sources and layers, so updates can rely on it
  const mapRef = useRef<Map | null>(null)
  const [ready, setReady] = useState(0)
  const [failed, setFailed] = useState(false)
  const roadsRef = useRef(roads)
  roadsRef.current = roads
  const pickRef = useRef({ picking, onPick, onSelect })
  pickRef.current = { picking, onPick, onSelect }
  const tourEnd = useRef(onTourEnd)
  tourEnd.current = onTourEnd

  // A new base map means a new map object; the layers below are added to each one
  useEffect(() => {
    if (!container.current) return
    const key = process.env.NEXT_PUBLIC_MAPTILER_KEY
    const style =
      satellite && key
        ? `https://api.maptiler.com/maps/hybrid/style.json?key=${key}`
        : 'https://tiles.openfreemap.org/styles/liberty'
    const previous = instance.current
    const map = new maplibregl.Map({
      container: container.current,
      style,
      center: previous?.getCenter() ?? CITY_CENTRE,
      zoom: previous?.getZoom() ?? 16,
      pitch: previous?.getPitch() ?? 62,
      bearing: previous?.getBearing() ?? -28,
      maxPitch: 75,
      attributionControl: { compact: true },
    })
    previous?.remove()
    instance.current = map
    mapRef.current = null
    setReady(0)
    setFailed(false)
    // Zoom, compass and tilt: a white card like the other map controls
    map.addControl(new maplibregl.NavigationControl({ showZoom: true, showCompass: true, visualizePitch: true }), 'bottom-right')
    // The toolbar and panels settle after the map is made, so follow the box's size
    const watcher = new ResizeObserver(() => map.resize())
    watcher.observe(container.current)
    const giveUp = window.setTimeout(() => setFailed(true), 25_000)

    map.once('load', () => {
      window.clearTimeout(giveUp)
      // The style may bring its own flat or extruded buildings; ours replace them
      for (const layer of map.getStyle().layers ?? []) {
        if (/building/i.test(layer.id)) map.setLayoutProperty(layer.id, 'visibility', 'none')
      }
      map.addSource('city', { type: 'vector', url: 'https://tiles.openfreemap.org/planet' })
      map.addSource('roads', { type: 'geojson', data: lines([], null) })
      map.addSource('route', { type: 'geojson', data: line([]) })
      map.addSource('cars', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
      map.addSource('walls', { type: 'geojson', data: walls([]) })
      map.addSource('beacon', { type: 'geojson', data: walls([]) })
      map.addSource('doubt', { type: 'geojson', data: line([]) })
      const round = { 'line-cap': 'round' as const, 'line-join': 'round' as const }
      map.addLayer({
        id: 'buildings-3d',
        type: 'fill-extrusion',
        source: 'city',
        'source-layer': 'building',
        minzoom: 12.5,
        paint: {
          'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 5], 0, '#e7e5e0', 12, '#cfd2d6', 40, '#9aa4b2'],
          'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 5],
          'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
          'fill-extrusion-opacity': 0.88,
        },
      })
      map.addLayer({ id: 'road-halo', type: 'line', source: 'roads', layout: round, paint: { 'line-color': ['get', 'colour'], 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 10, 16, 46], 'line-blur': ['interpolate', ['linear'], ['zoom'], 11, 6, 16, 26], 'line-opacity': 0.6 } })
      map.addLayer({ id: 'road-glow', type: 'line', source: 'roads', layout: round, paint: { 'line-color': ['get', 'colour'], 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 5, 16, 20], 'line-blur': 4, 'line-opacity': 0.85 } })
      map.addLayer({ id: 'road-core', type: 'line', source: 'roads', layout: round, paint: { 'line-color': ['get', 'colour'], 'line-width': ['case', ['get', 'selected'], 9, 4] } })
      map.addLayer({ id: 'doubt-fill', type: 'fill', source: 'doubt', paint: { 'fill-color': '#2563eb', 'fill-opacity': 0.14 } })
      map.addLayer({ id: 'doubt-edge', type: 'line', source: 'doubt', paint: { 'line-color': '#2563eb', 'line-width': 2 } })
      map.addLayer({ id: 'route', type: 'line', source: 'route', layout: round, paint: { 'line-color': '#ffffff', 'line-width': 5, 'line-dasharray': [1.2, 1.4] } })
      map.addLayer({ id: 'walls', type: 'fill-extrusion', source: 'walls', paint: { 'fill-extrusion-color': ['get', 'colour'], 'fill-extrusion-height': ['get', 'height'], 'fill-extrusion-base': ['get', 'base'], 'fill-extrusion-opacity': 0.6 } })
      map.addLayer({ id: 'cars', type: 'fill-extrusion', source: 'cars', paint: { 'fill-extrusion-color': ['get', 'colour'], 'fill-extrusion-height': ['get', 'height'], 'fill-extrusion-base': ['get', 'base'], 'fill-extrusion-opacity': 1 } })
      map.addLayer({ id: 'beacon', type: 'fill-extrusion', source: 'beacon', paint: { 'fill-extrusion-color': ['get', 'colour'], 'fill-extrusion-height': ['get', 'height'], 'fill-extrusion-base': ['get', 'base'], 'fill-extrusion-opacity': 0.75 } })
      // A horizon and haze give the tilted view depth
      map.setSky({ 'sky-color': '#05070d', 'horizon-color': '#3a4256', 'fog-color': '#0b0e16', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.55 })
      map.setLight({ anchor: 'viewport', position: [1.4, 210, 40], intensity: 0.45 })
      map.on('click', (event) => {
        if (pickRef.current.picking) return pickRef.current.onPick([event.lngLat.lng, event.lngLat.lat])
        const hit = map.queryRenderedFeatures(event.point, { layers: ['road-glow'] })[0]
        if (hit) pickRef.current.onSelect(String(hit.properties.id))
      })
      mapRef.current = map
      setReady((n) => n + 1)
    })
    return () => {
      window.clearTimeout(giveUp)
      watcher.disconnect()
    }
  }, [satellite])

  useEffect(
    () => () => {
      instance.current?.remove()
      instance.current = null
      mapRef.current = null
    },
    [],
  )

  // Roads, their name tags and incident pins
  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map) return
    ;(map.getSource('roads') as GeoJSONSource).setData(lines(roads, selected))
    ;(map.getSource('walls') as GeoJSONSource).setData(walls(roads))
    const markers = roads.map((road) =>
      new maplibregl.Marker({ element: tag(LEVEL_COLOR[road.level], road.name, () => pickRef.current.onSelect(road.id)), anchor: 'bottom' })
        .setLngLat(along(road.path, pathLength(road.path) * 0.62))
        .addTo(map),
    )
    for (const incident of incidents) {
      if (!incident.coordinates) continue
      markers.push(
        new maplibregl.Marker({ element: tag('#ff1f3d', `⚠ ${incident.note || 'Incident'}`, () => undefined), anchor: 'top' })
          .setLngLat(incident.coordinates as LngLat)
          .addTo(map),
      )
    }
    return () => markers.forEach((marker) => marker.remove())
  }, [ready, roads, incidents, selected])

  // Moving dots show how busy each road is. They are illustrative, not tracked vehicles.
  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map) return
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const started = performance.now()
    const draw = () => {
      const source = map.getSource('cars') as GeoJSONSource | undefined
      if (!source) return
      const seconds = still ? 0 : (performance.now() - started) / 1000
      source.setData({
        type: 'FeatureCollection',
        features: roadsRef.current.flatMap((road) => {
          const length = pathLength(road.path)
          if (!length) return []
          const travelled = seconds * (LEVEL_SPEED[road.level] / 3.6) * 3
          return Array.from({ length: CARS[road.level] }, (_, i) => {
            const at = (travelled + (i * length) / CARS[road.level]) % length
            const tail = along(road.path, Math.max(0, at - 14))
            return block(slab(tail, along(road.path, Math.max(14, at)), 7, 9), i % 3 ? '#f5f5f5' : '#111111', 9, 1)
          })
        }),
      })
    }
    draw()
    if (still) return
    const timer = window.setInterval(draw, 100)
    return () => window.clearInterval(timer)
  }, [ready, roads])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || !you) return
    const marker = new maplibregl.Marker({ element: avatar(youLabel), anchor: 'top', offset: [0, -23] }).setLngLat(you).addTo(map)
    // A column of light so the spot can be found among the buildings
    const d = 0.00012
    const [x, y] = you
    ;(map.getSource('beacon') as GeoJSONSource).setData({ type: 'FeatureCollection', features: [block(slab([x - d, y], [x + d, y], 26), '#ffffff', 160)] })
    return () => void marker.remove()
  }, [ready, you, youLabel])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map) return
    const ring: LngLat[] = []
    if (you && youRadius) {
      const k = 111_320
      for (let i = 0; i <= 64; i++) {
        const turn = (i / 64) * 2 * Math.PI
        ring.push([you[0] + (Math.cos(turn) * youRadius) / (k * Math.cos((you[1] * Math.PI) / 180)), you[1] + (Math.sin(turn) * youRadius) / k])
      }
    }
    ;(map.getSource('doubt') as GeoJSONSource).setData(ring.length ? block(ring, '#2563eb', 0) : line([]))
  }, [ready, you, youRadius])

  const placeRef = useRef(onPlace)
  placeRef.current = onPlace
  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || !you) return
    const read = () => placeRef.current(placeAt(map, you))
    map.on('idle', read)
    read()
    return () => void map.off('idle', read)
  }, [ready, you])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map) return
    ;(map.getSource('route') as GeoJSONSource).setData(line(routePath))
  }, [ready, routePath])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map) return
    for (const id of ['road-halo', 'road-glow']) map.setLayoutProperty(id, 'visibility', glow ? 'visible' : 'none')
    for (const id of ['buildings-3d', 'beacon']) map.setLayoutProperty(id, 'visibility', threeD ? 'visible' : 'none')
    map.setLayoutProperty('walls', 'visibility', threeD && glow ? 'visible' : 'none')
  }, [ready, glow, threeD])

  useEffect(() => {
    mapRef.current?.easeTo({ pitch: threeD ? 62 : 0, bearing: threeD ? -28 : 0, duration: 800 })
  }, [threeD])

  useEffect(() => {
    if (ready && focus) mapRef.current?.flyTo({ center: focus.at, zoom: focus.zoom ?? 15, duration: 1400 })
  }, [ready, focus])

  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map || !tour) return
    let frame = 0
    let last = performance.now()
    const turn = (now: number) => {
      map.setBearing(map.getBearing() + ((now - last) / 1000) * 5)
      last = now
      frame = requestAnimationFrame(turn)
    }
    frame = requestAnimationFrame(turn)
    const stop = () => tourEnd.current()
    const events = ['mousedown', 'touchstart', 'wheel'] as const
    for (const name of events) map.getCanvas().addEventListener(name, stop, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      for (const name of events) map.getCanvas().removeEventListener(name, stop)
    }
  }, [ready, tour])

  useEffect(() => {
    const canvas = mapRef.current?.getCanvas()
    if (canvas) canvas.style.cursor = picking ? 'crosshair' : ''
  }, [ready, picking])

  return (
    <div className="absolute inset-0 bg-white">
      {/* maplibre sets position: relative on its container, so the size comes from h/w */}
      <div ref={container} className="h-full w-full" />
      {!ready ? <MapSkeleton failed={failed} /> : null}
    </div>
  )
}
