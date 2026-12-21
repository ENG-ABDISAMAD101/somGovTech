import type { VisionTrack, VisionTracksFile } from '@/components/vision-overlay'

export type StreamSessionInfo = {
  sessionId: string
  source: 'recorded' | 'live' | string
  delay_s: number
  sampleFps?: number
  establishesViolation?: boolean
}

export type StreamEvent = {
  type: string
  mediaTime_s?: number
  track_id?: number
  state?: string
  bbox?: { x: number; y: number; w: number; h: number } | null
  confidence?: number
  class?: string
  plate?: string | null
  plate_bbox?: { x: number; y: number; w: number; h: number } | null
  plate_confidence?: number
  tax_status?: string | null
  overlay_color?: string | null
  latency_ms?: number
  delay_s?: number
  metrics?: Record<string, unknown>
  establishes_violation?: boolean
  source?: string
}

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000'

/** Empty VisionTracksFile seed for streaming merge. */
export function emptyStreamTracks(source: string = 'recorded'): VisionTracksFile {
  return {
    fps: 2,
    source,
    tracks: [],
  }
}

/**
 * Merge a streaming SSE event into a VisionTracksFile-compatible structure.
 * EXPIRED clears plate/tax and stops appending frames for that track.
 */
export function applyStreamEvent(file: VisionTracksFile, ev: StreamEvent): VisionTracksFile {
  if (ev.type === 'session_start' || ev.type === 'session_end' || ev.type === 'error') {
    return file
  }
  const tid = ev.track_id
  if (tid == null || !Number.isFinite(tid)) return file

  const tracks = [...(file.tracks || [])]
  let idx = tracks.findIndex((t) => t.track_id === tid)
  if (idx < 0) {
    tracks.push({
      track_id: tid,
      class: ev.class,
      frames: [],
      plate: null,
      tax_status: null,
    })
    idx = tracks.length - 1
  }
  const track: VisionTrack = { ...tracks[idx]!, frames: [...(tracks[idx]!.frames || [])] }

  if (ev.type === 'track_expired' || ev.state === 'EXPIRED') {
    // Drop the track entirely so overlays cannot linger
    return { ...file, tracks: tracks.filter((t) => t.track_id !== tid) }
  }

  if (ev.bbox && typeof ev.mediaTime_s === 'number') {
    const last = track.frames[track.frames.length - 1]
    // Avoid duplicate identical timestamps
    if (!last || Math.abs(last.time_s - ev.mediaTime_s) > 1e-4) {
      track.frames.push({
        frame: track.frames.length + 1,
        time_s: ev.mediaTime_s,
        bbox: ev.bbox,
        confidence: ev.confidence,
      })
      // Bound memory — keep recent samples only
      if (track.frames.length > 180) {
        track.frames = track.frames.slice(-120)
      }
    } else {
      track.frames[track.frames.length - 1] = {
        ...last,
        bbox: ev.bbox,
        confidence: ev.confidence ?? last.confidence,
      }
    }
  }

  if (ev.type === 'plate' || ev.plate) {
    if (ev.plate) {
      track.plate = ev.plate
      track.plate_confidence = ev.plate_confidence ?? track.plate_confidence
      track.plate_evidence = {
        time_s: ev.mediaTime_s ?? track.plate_evidence?.time_s ?? 0,
        bbox: ev.bbox || track.plate_evidence?.bbox,
        plate_bbox: ev.plate_bbox || track.plate_evidence?.plate_bbox,
      }
    }
  }
  if (ev.type === 'tax' || ev.tax_status) {
    const status = (ev.tax_status || '').toUpperCase()
    track.tax_status = status === 'GREEN' || status === 'RED' ? status : track.tax_status
  }
  if (ev.class) track.class = ev.class
  if (ev.state) track.state = ev.state

  tracks[idx] = track
  return { ...file, tracks, source: ev.source || file.source }
}

export type SessionSubscription = {
  close: () => void
}

/**
 * Subscribe to vision session SSE. Uses fetch streaming so Authorization header works.
 */
export function subscribeVisionSession(
  sessionId: string,
  token: string,
  handlers: {
    onEvent: (ev: StreamEvent) => void
    onError?: (err: Error) => void
    onEnd?: () => void
  },
): SessionSubscription {
  const ac = new AbortController()
  ;(async () => {
    try {
      const res = await fetch(`${API}/vision/sessions/${sessionId}/events`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: ac.signal,
      })
      if (!res.ok || !res.body) {
        throw new Error(`Session events failed (${res.status})`)
      }
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        const chunks = buf.split('\n\n')
        buf = chunks.pop() || ''
        for (const chunk of chunks) {
          if (chunk.startsWith('event: end')) {
            handlers.onEnd?.()
            return
          }
          const line = chunk.split('\n').find((l) => l.startsWith('data: '))
          if (!line) continue
          try {
            const ev = JSON.parse(line.slice(6)) as StreamEvent
            handlers.onEvent(ev)
          } catch {
            /* ignore malformed */
          }
        }
      }
      handlers.onEnd?.()
    } catch (err) {
      if (ac.signal.aborted) return
      handlers.onError?.(err instanceof Error ? err : new Error(String(err)))
    }
  })()
  return { close: () => ac.abort() }
}

export async function postSessionCursor(
  api: <T>(path: string, init?: RequestInit) => Promise<T>,
  sessionId: string,
  mediaTime_s: number,
) {
  return api(`/vision/sessions/${sessionId}/cursor`, {
    method: 'POST',
    body: JSON.stringify({ mediaTime_s }),
  })
}
