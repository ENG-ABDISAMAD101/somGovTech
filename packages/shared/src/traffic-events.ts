/**
 * SOMGOV traffic event standard + adapters + playback sync.
 *
 * Standard format (new files):
 *   { sceneId, cameraId, events: [{ id, timestamp, plateNumber?, vehicleId?, taxStatus?, confidence?, evidenceImage? }] }
 *   - sceneId identifies the traffic scene/video.
 *   - events[].timestamp is seconds from the start of the video.
 *   - events[].id is unique within the file (duplicate ids are rejected).
 *
 * Legacy format (existing files, e.g. public/cctv/cam-km4.json) is read-only and is
 * converted by `adaptLegacyTrafficJson`. Source files are never modified.
 */

export type TrafficEvent = {
  id: string
  timestamp: number
  plateNumber: string | null
  vehicleId: string | null
  taxStatus: string | null
  confidence: number | null
  evidenceImage: string | null
  /** Where the event came from: 'standard' or 'legacy-track'. */
  origin: 'standard' | 'legacy-track'
}

export type TrafficEventFile = {
  sceneId: string
  cameraId: string
  events: TrafficEvent[]
}

export class TrafficEventFormatError extends Error {}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** Validate and normalize a file already in the standard format. */
export function normalizeStandardEvents(raw: unknown): TrafficEventFile {
  if (!raw || typeof raw !== 'object') throw new TrafficEventFormatError('Event file must be an object')
  const input = raw as Record<string, unknown>
  const sceneId = str(input.sceneId)
  const cameraId = str(input.cameraId) ?? sceneCameraFallback(input)
  if (!sceneId) throw new TrafficEventFormatError('sceneId is required')
  if (!cameraId) throw new TrafficEventFormatError('cameraId is required')
  if (!Array.isArray(input.events)) throw new TrafficEventFormatError('events must be an array')

  const seen = new Set<string>()
  const events: TrafficEvent[] = []
  input.events.forEach((row, index) => {
    if (!row || typeof row !== 'object') throw new TrafficEventFormatError(`events[${index}] must be an object`)
    const e = row as Record<string, unknown>
    const timestamp = num(e.timestamp)
    if (timestamp === null || timestamp < 0) throw new TrafficEventFormatError(`events[${index}].timestamp must be seconds >= 0`)
    const id = str(e.id) ?? str(e.eventId)
    if (!id) throw new TrafficEventFormatError(`events[${index}].id is required`)
    if (seen.has(id)) throw new TrafficEventFormatError(`duplicate event id: ${id}`)
    seen.add(id)
    events.push({
      id,
      timestamp,
      plateNumber: str(e.plateNumber),
      vehicleId: str(e.vehicleId),
      taxStatus: str(e.taxStatus),
      confidence: num(e.confidence),
      evidenceImage: str(e.evidenceImage),
      origin: 'standard',
    })
  })
  events.sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id))
  return { sceneId, cameraId, events }
}

function sceneCameraFallback(input: Record<string, unknown>): string | null {
  return str(input.camera_id)
}

type LegacyDetection = {
  track_id?: unknown
  plate?: unknown
  plate_status?: unknown
  plate_confidence?: unknown
  class?: unknown
}

type LegacyFrame = { time_s?: unknown; detections?: unknown }

/**
 * Convert a legacy per-frame detection file into discrete events.
 * One event per track: the first frame where the track has a plate read.
 * The source object is not modified.
 */
export function adaptLegacyTrafficJson(raw: unknown, sceneId: string): TrafficEventFile {
  if (!raw || typeof raw !== 'object') throw new TrafficEventFormatError('Legacy file must be an object')
  const input = raw as Record<string, unknown>
  const cameraId = str(input.camera_id) ?? str(input.cameraId)
  if (!cameraId) throw new TrafficEventFormatError('legacy file has no camera_id')
  const frames = Array.isArray(input.frames) ? (input.frames as LegacyFrame[]) : []

  const firstByTrack = new Map<string, TrafficEvent>()
  for (const frame of frames) {
    const time = num(frame.time_s)
    if (time === null || !Array.isArray(frame.detections)) continue
    for (const det of frame.detections as LegacyDetection[]) {
      const plate = str(det.plate)
      if (!plate) continue
      const trackKey = String(det.track_id ?? 'untracked')
      if (firstByTrack.has(trackKey)) continue
      firstByTrack.set(trackKey, {
        id: `${cameraId}:track-${trackKey}`,
        timestamp: time,
        plateNumber: plate,
        vehicleId: null,
        taxStatus: null,
        confidence: num(det.plate_confidence),
        evidenceImage: null,
        origin: 'legacy-track',
      })
    }
  }
  const events = [...firstByTrack.values()].sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id))
  return { sceneId, cameraId, events }
}

// ---------------------------------------------------------------------------
// Playback sync
// ---------------------------------------------------------------------------

export type PlaybackState = {
  /** Last video time seen, in seconds. */
  lastTime: number
  /** Event ids already fired during the current loop cycle. */
  fired: Set<string>
}

export function newPlaybackState(): PlaybackState {
  return { lastTime: 0, fired: new Set() }
}

/** A forward jump larger than this (seconds) is treated as a seek: skipped events are marked, not alerted. */
export const SEEK_THRESHOLD_S = 1.5

/**
 * Advance playback to `nowTime` and return the events that should alert now.
 *
 * Rules:
 * - Events fire once per loop cycle when playback crosses their timestamp.
 * - Moving backward (loop wrap or seek back) re-arms events at or after the new time.
 * - A forward seek past SEEK_THRESHOLD_S marks the skipped events as fired without alerting.
 * - Call only while the video is playing; a paused video must not call this.
 */
export function advancePlayback(
  events: TrafficEvent[],
  state: PlaybackState,
  nowTime: number,
): { fire: TrafficEvent[]; state: PlaybackState } {
  const last = state.lastTime
  const fired = new Set(state.fired)

  if (nowTime < last) {
    // Loop wrap or seek backward: re-arm everything at or after the new position.
    for (const e of events) if (e.timestamp >= nowTime) fired.delete(e.id)
    return { fire: [], state: { lastTime: nowTime, fired } }
  }

  const fire: TrafficEvent[] = []
  const forwardJump = nowTime - last > SEEK_THRESHOLD_S
  for (const e of events) {
    if (e.timestamp > last && e.timestamp <= nowTime && !fired.has(e.id)) {
      fired.add(e.id)
      if (!forwardJump) fire.push(e)
    }
  }
  return { fire, state: { lastTime: nowTime, fired } }
}

/** Build the event timeline for one camera from already-loaded files; rejects duplicate ids across files. */
export function mergeTimelines(files: TrafficEventFile[]): TrafficEvent[] {
  const seen = new Set<string>()
  const out: TrafficEvent[] = []
  for (const file of files) {
    for (const e of file.events) {
      if (seen.has(e.id)) throw new TrafficEventFormatError(`duplicate event id across files: ${e.id}`)
      seen.add(e.id)
      out.push(e)
    }
  }
  return out.sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id))
}
