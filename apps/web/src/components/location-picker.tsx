'use client'

import { useEffect, useRef } from 'react'
import maplibregl, { type Map, type Marker } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { MapPin } from 'lucide-react'

const MOGADISHU: [number, number] = [45.3182, 2.0469]
const BOUNDS: [[number, number], [number, number]] = [
  [45.22, 1.96],
  [45.4, 2.12],
]

function basemapStyle() {
  const key = process.env.NEXT_PUBLIC_MAPTILER_KEY?.trim()
  if (key) return `https://api.maptiler.com/maps/streets-v2/style.json?key=${key}`
  return 'https://tiles.openfreemap.org/styles/bright'
}

export function LocationPicker({
  lng,
  lat,
  onPick,
  className,
}: {
  lng: number | null
  lat: number | null
  onPick: (lng: number, lat: number) => void
  className?: string
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<Map | null>(null)
  const markerRef = useRef<Marker | null>(null)
  const onPickRef = useRef(onPick)
  onPickRef.current = onPick

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: basemapStyle(),
      center: lng != null && lat != null ? [lng, lat] : MOGADISHU,
      zoom: lng != null && lat != null ? 14.5 : 12.2,
      maxBounds: BOUNDS,
      attributionControl: false,
    })
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')
    mapRef.current = map

    map.on('click', (event) => {
      const { lng: nextLng, lat: nextLat } = event.lngLat
      onPickRef.current(nextLng, nextLat)
    })

    map.on('load', () => {
      map.resize()
    })

    return () => {
      markerRef.current?.remove()
      markerRef.current = null
      map.remove()
      mapRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const map = mapRef.current
    if (!map || lng == null || lat == null) return

    if (!markerRef.current) {
      const el = document.createElement('div')
      el.className = 'location-picker-pin'
      el.innerHTML =
        '<div style="width:18px;height:18px;border-radius:999px;background:#111827;border:3px solid #fff;box-shadow:0 6px 16px rgba(15,23,42,.35)"></div>'
      markerRef.current = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([lng, lat]).addTo(map)
    } else {
      markerRef.current.setLngLat([lng, lat])
    }
    map.easeTo({ center: [lng, lat], duration: 350 })
  }, [lng, lat])

  return (
    <div className={className}>
      <div className="relative overflow-hidden rounded-[14px] border border-[#E8E8E8] bg-[#F8FAFC]">
        <div ref={containerRef} className="h-[220px] w-full" />
        {!lng || !lat ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center bg-gradient-to-t from-white/95 to-transparent px-3 pb-3 pt-8">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/95 px-3 py-1.5 text-[12px] font-medium text-[#52525b] shadow-sm ring-1 ring-[#E8E8E8]">
              <MapPin className="h-3.5 w-3.5" strokeWidth={1.85} />
              Tap the map to drop the checkpoint pin
            </span>
          </div>
        ) : (
          <div className="absolute left-2 top-2 rounded-full bg-white/95 px-2.5 py-1 text-[11px] font-medium tabular-nums text-[#0f172a] shadow-sm ring-1 ring-[#E8E8E8]">
            {lat.toFixed(5)}, {lng.toFixed(5)}
          </div>
        )}
      </div>
    </div>
  )
}
