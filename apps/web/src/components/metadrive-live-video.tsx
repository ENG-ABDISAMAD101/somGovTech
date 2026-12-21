'use client'

/**
 * Smooth MetaDrive live video — paints JPEG frames to canvas at ~15fps.
 * Avoids slideshow <img> swaps / object-URL flicker.
 */

import { useEffect, useRef, useState } from 'react'
import { API } from '@/lib/auth'

export function MetaDriveLiveVideo({
  token,
  active,
  className,
}: {
  token: string | null
  active: boolean
  className?: string
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [ready, setReady] = useState(false)
  const [fps, setFps] = useState(0)

  useEffect(() => {
    if (!active || !token) {
      setReady(false)
      setFps(0)
      return
    }

    let dead = false
    let inflight = false
    let frames = 0
    let fpsWindowStart = performance.now()
    const controller = new AbortController()

    const paint = async () => {
      if (dead || inflight) return
      inflight = true
      try {
        const res = await fetch(`${API}/demo-traffic/frame.jpg?t=${Date.now()}`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
          signal: controller.signal,
        })
        if (!res.ok) return
        const blob = await res.blob()
        if (blob.size < 800) return
        const bmp = await createImageBitmap(blob)
        const canvas = canvasRef.current
        if (canvas && !dead) {
          if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
            canvas.width = bmp.width
            canvas.height = bmp.height
          }
          const ctx = canvas.getContext('2d', { alpha: false })
          if (ctx) {
            ctx.drawImage(bmp, 0, 0)
            setReady(true)
            frames += 1
            const now = performance.now()
            if (now - fpsWindowStart >= 1000) {
              setFps(frames)
              frames = 0
              fpsWindowStart = now
            }
          }
        }
        bmp.close()
      } catch {
        // abort / network — ignore
      } finally {
        inflight = false
      }
    }

    // ~15fps video cadence
    const id = window.setInterval(() => void paint(), 66)
    void paint()

    return () => {
      dead = true
      controller.abort()
      window.clearInterval(id)
    }
  }, [token, active])

  return (
    <div className={`relative bg-[#0b1220] ${className || ''}`}>
      <canvas ref={canvasRef} className="h-full w-full object-cover" />
      {!ready ? (
        <div className="absolute inset-0 flex items-center justify-center text-sm text-white/45">
          {active ? 'Starting MetaDrive video…' : 'Video idle — start the scenario'}
        </div>
      ) : null}
      {ready ? (
        <div className="pointer-events-none absolute right-3 top-3 rounded bg-black/55 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
          LIVE · {fps || '—'} fps
        </div>
      ) : null}
    </div>
  )
}
