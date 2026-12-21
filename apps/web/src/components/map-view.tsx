'use client'

import { useEffect, useRef } from 'react'
import maplibregl, { type Map, type GeoJSONSource, type MapLayerMouseEvent } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'

type Segment = {
  id: string
  name: string
  congestion?: string
  district?: string
  source?: string
  geometry: { coordinates: number[][] }
}

type CameraMark = {
  id: string
  name: string
  coordinates: number[]
  status?: string
  feedType?: string
}

type RouteStop = {
  coordinates: [number, number] | number[] | null
  label?: string
}

type IncidentMark = {
  id: string
  note?: string
  type?: string
  coordinates?: number[] | null
  validation?: string
  source?: string
}

const MOGADISHU: [number, number] = [45.3182, 2.0469]
const BOUNDS: [[number, number], [number, number]] = [
  [45.22, 1.96],
  [45.4, 2.12],
]

const CONGESTION_COLOR: Record<string, string> = {
  GREEN: '#1f9d6a',
  YELLOW: '#d6a21e',
  ORANGE: '#e06a1f',
  RED: '#d64555',
  GRAY: '#8b95a8',
}

function congestionWeight(level?: string) {
  if (level === 'RED') return 4
  if (level === 'ORANGE') return 3
  if (level === 'YELLOW') return 2
  if (level === 'GREEN') return 1
  return 0.5
}

function roadCollection(segments: Segment[]) {
  return {
    type: 'FeatureCollection' as const,
    features: segments.map((segment) => ({
      type: 'Feature' as const,
      id: segment.id,
      properties: {
        id: segment.id,
        name: segment.name,
        district: segment.district ?? '',
        congestion: segment.congestion || 'GRAY',
        source: segment.source || 'simulated',
      },
      geometry: { type: 'LineString' as const, coordinates: segment.geometry.coordinates },
    })),
  }
}

function heatCollection(segments: Segment[]) {
  return {
    type: 'FeatureCollection' as const,
    features: segments.flatMap((segment) => {
      const coords = segment.geometry.coordinates
      const mid = coords[Math.floor(coords.length / 2)] || coords[0]
      if (!mid) return []
      return [
        {
          type: 'Feature' as const,
          properties: {
            mag: congestionWeight(segment.congestion),
            congestion: segment.congestion || 'GRAY',
            name: segment.name,
          },
          geometry: { type: 'Point' as const, coordinates: mid },
        },
      ]
    }),
  }
}

function cameraCollection(cameras: CameraMark[]) {
  return {
    type: 'FeatureCollection' as const,
    features: cameras
      .filter((camera) => camera.coordinates?.length >= 2)
      .map((camera) => ({
        type: 'Feature' as const,
        properties: {
          id: camera.id,
          name: camera.name,
          status: camera.status || 'unknown',
          feedType: camera.feedType || 'simulated',
        },
        geometry: { type: 'Point' as const, coordinates: camera.coordinates },
      })),
  }
}

function routeCollection(route: RouteStop[]) {
  const coords = route.map((stop) => stop.coordinates).filter(Boolean) as number[][]
  return {
    type: 'FeatureCollection' as const,
    features:
      coords.length > 1
        ? [
            {
              type: 'Feature' as const,
              properties: {},
              geometry: { type: 'LineString' as const, coordinates: coords },
            },
          ]
        : [],
  }
}

function incidentCollection(incidents: IncidentMark[]) {
  return {
    type: 'FeatureCollection' as const,
    features: incidents
      .filter((incident) => incident.coordinates && incident.coordinates.length >= 2)
      .map((incident) => ({
        type: 'Feature' as const,
        properties: {
          id: incident.id,
          note: incident.note || incident.type || 'Incident',
          validation: incident.validation || 'subject to validation',
          source: incident.source || 'simulated',
        },
        geometry: { type: 'Point' as const, coordinates: incident.coordinates as number[] },
      })),
  }
}

/**
 * MapLibre GL JS itself needs no API key.
 * Default basemap: OpenFreeMap (free, no key) — same family as the official MapLibre 3D buildings example.
 * MapTiler is optional polish when NEXT_PUBLIC_MAPTILER_KEY is set.
 */
function basemapStyle(light: boolean, key: string | undefined, satellite: boolean) {
  if (key) {
    if (satellite) return `https://api.maptiler.com/maps/hybrid/style.json?key=${key}`
    return light
      ? `https://api.maptiler.com/maps/streets-v2/style.json?key=${key}`
      : `https://api.maptiler.com/maps/streets-v2-dark/style.json?key=${key}`
  }
  // Official MapLibre path: free vector tiles, no key
  return light
    ? 'https://tiles.openfreemap.org/styles/bright'
    : 'https://tiles.openfreemap.org/styles/dark'
}

function add3dBuildings(map: Map, light: boolean) {
  if (map.getLayer('3d-buildings')) return
  const layers = map.getStyle().layers ?? []
  let labelLayerId: string | undefined
  for (const layer of layers) {
    if (layer.type === 'symbol' && (layer.layout as { 'text-field'?: unknown } | undefined)?.['text-field']) {
      labelLayerId = layer.id
      break
    }
  }
  if (!map.getSource('openfreemap-buildings')) {
    map.addSource('openfreemap-buildings', {
      type: 'vector',
      url: 'https://tiles.openfreemap.org/planet',
    })
  }
  map.addLayer(
    {
      id: '3d-buildings',
      source: 'openfreemap-buildings',
      'source-layer': 'building',
      type: 'fill-extrusion',
      minzoom: 14,
      filter: ['!=', ['get', 'hide_3d'], true],
      paint: {
        'fill-extrusion-color': light
          ? ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 10], 0, '#d7e0dc', 40, '#8aa39c', 120, '#3ee0c2']
          : ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 10], 0, '#1a2c30', 40, '#2f5d58', 120, '#3ee0c2'],
        'fill-extrusion-height': [
          'interpolate',
          ['linear'],
          ['zoom'],
          14,
          0,
          15.5,
          ['coalesce', ['get', 'render_height'], 8],
        ],
        'fill-extrusion-base': [
          'interpolate',
          ['linear'],
          ['zoom'],
          14,
          0,
          15.5,
          ['coalesce', ['get', 'render_min_height'], 0],
        ],
        'fill-extrusion-opacity': 0.72,
      },
    },
    labelLayerId,
  )
}

function setSourceData(map: Map, id: string, data: GeoJSON.FeatureCollection) {
  const source = map.getSource(id) as GeoJSONSource | undefined
  if (source) source.setData(data)
}

function fitToSegments(map: Map, segments: Segment[]) {
  const bounds = new maplibregl.LngLatBounds()
  let hasPoint = false
  for (const segment of segments) {
    for (const coord of segment.geometry.coordinates) {
      bounds.extend(coord as [number, number])
      hasPoint = true
    }
  }
  if (!hasPoint) return
  map.fitBounds(bounds, { padding: 56, maxZoom: 13.5, duration: 900 })
}

function addSomgovLayers(map: Map, light: boolean) {
  if (map.getSource('roads')) return

  map.addSource('roads', { type: 'geojson', data: roadCollection([]), promoteId: 'id' })
  map.addSource('heat', { type: 'geojson', data: heatCollection([]) })
  map.addSource('cameras', { type: 'geojson', data: cameraCollection([]) })
  map.addSource('trace', { type: 'geojson', data: routeCollection([]) })
  map.addSource('incidents', { type: 'geojson', data: incidentCollection([]) })

  map.addLayer({
    id: 'heat',
    type: 'heatmap',
    source: 'heat',
    maxzoom: 15,
    paint: {
      'heatmap-weight': ['interpolate', ['linear'], ['get', 'mag'], 0, 0, 4, 1],
      'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 10, 0.6, 14, 1.4],
      'heatmap-color': [
        'interpolate',
        ['linear'],
        ['heatmap-density'],
        0,
        'rgba(33,102,172,0)',
        0.2,
        'rgb(103,169,207)',
        0.4,
        'rgb(209,229,240)',
        0.6,
        'rgb(253,219,199)',
        0.8,
        'rgb(239,138,98)',
        1,
        'rgb(178,24,43)',
      ],
      'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 10, 18, 14, 36],
      'heatmap-opacity': ['interpolate', ['linear'], ['zoom'], 11, 0.75, 14.5, 0.25],
    },
  })

  map.addLayer({
    id: 'roads-casing',
    type: 'line',
    source: 'roads',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-width': ['case', ['boolean', ['feature-state', 'hover'], false], 12, 8],
      'line-color': light ? '#0b1f1c' : '#041014',
      'line-opacity': 0.35,
    },
  })

  map.addLayer({
    id: 'roads',
    type: 'line',
    source: 'roads',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-width': ['case', ['boolean', ['feature-state', 'hover'], false], 7, 5],
      'line-color': [
        'match',
        ['get', 'congestion'],
        'GREEN',
        CONGESTION_COLOR.GREEN,
        'YELLOW',
        CONGESTION_COLOR.YELLOW,
        'ORANGE',
        CONGESTION_COLOR.ORANGE,
        'RED',
        CONGESTION_COLOR.RED,
        CONGESTION_COLOR.GRAY,
      ],
    },
  })

  map.addLayer({
    id: 'roads-label',
    type: 'symbol',
    source: 'roads',
    layout: {
      'symbol-placement': 'line',
      'text-field': ['get', 'name'],
      'text-size': 11,
      'text-font': ['Open Sans Regular', 'Arial Unicode MS Regular'],
      'text-max-angle': 30,
    },
    paint: {
      'text-color': light ? '#14241f' : '#e8f4f1',
      'text-halo-color': light ? '#f4f1ea' : '#071018',
      'text-halo-width': 1.2,
    },
  })

  map.addLayer({
    id: 'trace',
    type: 'line',
    source: 'trace',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': '#e2b15a',
      'line-width': 4,
      'line-dasharray': [1.6, 1.2],
    },
  })

  map.addLayer({
    id: 'cameras',
    type: 'circle',
    source: 'cameras',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 5, 15, 9],
      'circle-color': [
        'match',
        ['get', 'status'],
        'offline',
        '#d64555',
        'degraded',
        '#d6a21e',
        '#3ee0c2',
      ],
      'circle-stroke-width': 2,
      'circle-stroke-color': light ? '#14241f' : '#071018',
    },
  })

  map.addLayer({
    id: 'cameras-label',
    type: 'symbol',
    source: 'cameras',
    minzoom: 12.5,
    layout: {
      'text-field': ['get', 'name'],
      'text-offset': [0, 1.2],
      'text-size': 11,
      'text-font': ['Open Sans Regular', 'Arial Unicode MS Regular'],
    },
    paint: {
      'text-color': light ? '#14241f' : '#e8f4f1',
      'text-halo-color': light ? '#f4f1ea' : '#071018',
      'text-halo-width': 1,
    },
  })

  map.addLayer({
    id: 'incidents',
    type: 'circle',
    source: 'incidents',
    paint: {
      'circle-radius': 7,
      'circle-color': '#ff5d6c',
      'circle-stroke-width': 2,
      'circle-stroke-color': '#fff4d2',
    },
  })
}

export default function MapView({
  segments,
  route = [],
  cameras = [],
  incidents = [],
  light = false,
  showHeat = true,
  showControls = true,
  fitBounds = true,
  buildings3d = true,
  onSelect,
}: {
  segments: Segment[]
  route?: RouteStop[]
  cameras?: CameraMark[]
  incidents?: IncidentMark[]
  light?: boolean
  showHeat?: boolean
  showControls?: boolean
  fitBounds?: boolean
  buildings3d?: boolean
  onSelect?: (id: string) => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<Map | null>(null)
  const popupRef = useRef<maplibregl.Popup | null>(null)
  const hoveredRef = useRef<string | number | null>(null)
  const onSelectRef = useRef(onSelect)
  const satelliteRef = useRef(false)
  const buildingsRef = useRef(buildings3d)
  const fittedRef = useRef(false)
  onSelectRef.current = onSelect
  buildingsRef.current = buildings3d

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return
    const key = process.env.NEXT_PUBLIC_MAPTILER_KEY?.trim()
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: basemapStyle(light, key, false),
      center: MOGADISHU,
      zoom: 12.4,
      pitch: buildings3d ? 48 : light ? 0 : 28,
      bearing: buildings3d || !light ? -18 : 0,
      maxBounds: BOUNDS,
      attributionControl: { compact: true },
    })
    mapRef.current = map
    popupRef.current = new maplibregl.Popup({
      closeButton: true,
      closeOnClick: true,
      offset: 14,
      className: light ? 'somgov-popup-light' : 'somgov-popup-dark',
    })

    if (showControls) {
      map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right')
      map.addControl(new maplibregl.FullscreenControl(), 'bottom-right')
      map.addControl(new maplibregl.ScaleControl({ maxWidth: 120 }), 'bottom-left')
      map.addControl(
        new maplibregl.GeolocateControl({
          positionOptions: { enableHighAccuracy: true },
          trackUserLocation: true,
        }),
        'bottom-right',
      )
    }

    const onLoad = () => {
      if (buildingsRef.current) {
        try {
          add3dBuildings(map, light)
        } catch {
          // OpenFreeMap buildings are best-effort; congestion layers still load.
        }
      }
      addSomgovLayers(map, light)
      if (!showHeat) map.setLayoutProperty('heat', 'visibility', 'none')
      setSourceData(map, 'roads', roadCollection(segments))
      setSourceData(map, 'heat', heatCollection(segments))
      setSourceData(map, 'cameras', cameraCollection(cameras))
      setSourceData(map, 'trace', routeCollection(route))
      setSourceData(map, 'incidents', incidentCollection(incidents))
      if (fitBounds && segments.length && !fittedRef.current) {
        fittedRef.current = true
        fitToSegments(map, segments)
      }
    }

    map.on('load', onLoad)

    map.on('mousemove', 'roads', (event: MapLayerMouseEvent) => {
      map.getCanvas().style.cursor = 'pointer'
      const feature = event.features?.[0]
      const id = feature?.properties?.id ?? feature?.id
      if (id == null) return
      if (hoveredRef.current !== null && hoveredRef.current !== id) {
        map.setFeatureState({ source: 'roads', id: hoveredRef.current }, { hover: false })
      }
      hoveredRef.current = id
      map.setFeatureState({ source: 'roads', id }, { hover: true })
    })

    map.on('mouseleave', 'roads', () => {
      map.getCanvas().style.cursor = ''
      if (hoveredRef.current !== null) {
        map.setFeatureState({ source: 'roads', id: hoveredRef.current }, { hover: false })
        hoveredRef.current = null
      }
    })

    map.on('click', 'roads', (event: MapLayerMouseEvent) => {
      const feature = event.features?.[0]
      if (!feature?.properties) return
      const { id, name, congestion, district, source } = feature.properties as Record<string, string>
      popupRef.current
        ?.setLngLat(event.lngLat)
        .setHTML(
          `<strong>${name}</strong><br/>Congestion ${congestion}${district ? ` · ${district}` : ''}<br/><span style="opacity:.7">${source}</span>`,
        )
        .addTo(map)
      onSelectRef.current?.(id)
    })

    map.on('click', 'cameras', (event: MapLayerMouseEvent) => {
      const feature = event.features?.[0]
      if (!feature?.properties || !event.lngLat) return
      const { name, status, feedType } = feature.properties as Record<string, string>
      popupRef.current
        ?.setLngLat(event.lngLat)
        .setHTML(`<strong>${name}</strong><br/>${status} · ${String(feedType).toUpperCase()}`)
        .addTo(map)
    })

    map.on('click', 'incidents', (event: MapLayerMouseEvent) => {
      const feature = event.features?.[0]
      if (!feature?.properties || !event.lngLat) return
      const { note, validation, source } = feature.properties as Record<string, string>
      popupRef.current
        ?.setLngLat(event.lngLat)
        .setHTML(`<strong>${note}</strong><br/>${validation}<br/><span style="opacity:.7">${source}</span>`)
        .addTo(map)
    })

    map.on('mouseenter', 'cameras', () => {
      map.getCanvas().style.cursor = 'pointer'
    })
    map.on('mouseleave', 'cameras', () => {
      map.getCanvas().style.cursor = ''
    })

    return () => {
      popupRef.current?.remove()
      map.remove()
      mapRef.current = null
      fittedRef.current = false
    }
    // Intentionally mount once; data sync happens in the next effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [light, showControls])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !map.isStyleLoaded()) return
    if (!map.getSource('roads')) addSomgovLayers(map, light)
    setSourceData(map, 'roads', roadCollection(segments))
    setSourceData(map, 'heat', heatCollection(segments))
    setSourceData(map, 'cameras', cameraCollection(cameras))
    setSourceData(map, 'trace', routeCollection(route))
    setSourceData(map, 'incidents', incidentCollection(incidents))
    map.setLayoutProperty('heat', 'visibility', showHeat ? 'visible' : 'none')
    if (map.getLayer('3d-buildings')) {
      map.setLayoutProperty('3d-buildings', 'visibility', buildings3d ? 'visible' : 'none')
    } else if (buildings3d) {
      try {
        add3dBuildings(map, light)
      } catch {
        // ignore
      }
    }
    if (fitBounds && segments.length && !fittedRef.current) {
      fittedRef.current = true
      fitToSegments(map, segments)
    }
  }, [segments, cameras, route, incidents, showHeat, fitBounds, light, buildings3d])

  function reloadStyle(satellite: boolean) {
    const map = mapRef.current
    if (!map) return
    const key = process.env.NEXT_PUBLIC_MAPTILER_KEY?.trim()
    map.setStyle(basemapStyle(light, key, satellite))
    map.once('style.load', () => {
      if (buildingsRef.current) {
        try {
          add3dBuildings(map, light)
        } catch {
          // ignore
        }
      }
      addSomgovLayers(map, light)
      setSourceData(map, 'roads', roadCollection(segments))
      setSourceData(map, 'heat', heatCollection(segments))
      setSourceData(map, 'cameras', cameraCollection(cameras))
      setSourceData(map, 'trace', routeCollection(route))
      setSourceData(map, 'incidents', incidentCollection(incidents))
      map.setLayoutProperty('heat', 'visibility', showHeat ? 'visible' : 'none')
    })
  }

  function toggleSatellite() {
    satelliteRef.current = !satelliteRef.current
    reloadStyle(satelliteRef.current)
  }

  function toggleBuildings() {
    const map = mapRef.current
    if (!map) return
    buildingsRef.current = !buildingsRef.current
    if (!map.getLayer('3d-buildings') && buildingsRef.current) {
      try {
        add3dBuildings(map, light)
      } catch {
        return
      }
    }
    if (map.getLayer('3d-buildings')) {
      map.setLayoutProperty('3d-buildings', 'visibility', buildingsRef.current ? 'visible' : 'none')
    }
    map.easeTo({
      pitch: buildingsRef.current ? 48 : light ? 0 : 28,
      duration: 700,
    })
  }

  function resetView() {
    const map = mapRef.current
    if (!map) return
    if (segments.length) fitToSegments(map, segments)
    else {
      map.flyTo({
        center: MOGADISHU,
        zoom: 12.4,
        pitch: buildingsRef.current ? 48 : light ? 0 : 28,
        bearing: -18,
        duration: 900,
      })
    }
  }

  const chip = light
    ? 'pointer-events-auto rounded-full bg-white px-3 py-1.5 text-xs font-semibold text-pine shadow'
    : 'pointer-events-auto rounded-full border border-white/10 bg-[#0c1816]/90 px-3 py-1.5 text-xs font-semibold text-foam shadow'

  return (
    <div className="relative h-full min-h-[320px] w-full">
      <div ref={containerRef} className="h-full w-full" />
      <div className="pointer-events-none absolute left-3 top-3 z-10 flex flex-wrap gap-2">
        <button type="button" className={chip} onClick={resetView}>
          Fit Mogadishu
        </button>
        <button type="button" className={chip} onClick={toggleBuildings}>
          3D buildings
        </button>
        {process.env.NEXT_PUBLIC_MAPTILER_KEY ? (
          <button type="button" className={chip} onClick={toggleSatellite}>
            Satellite
          </button>
        ) : null}
      </div>
      <div
        className={`pointer-events-none absolute bottom-8 left-3 z-10 rounded-xl px-3 py-2 text-[10px] uppercase tracking-[0.14em] ${light ? 'bg-white/90 text-pine' : 'bg-[#0c1816]/85 text-mist border border-white/10'}`}
      >
        MapLibre · no key required · OpenFreeMap
      </div>
    </div>
  )
}
