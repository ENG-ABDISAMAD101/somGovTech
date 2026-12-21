import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  TrafficEventFormatError,
  adaptLegacyTrafficJson,
  advancePlayback,
  mergeTimelines,
  newPlaybackState,
  normalizeStandardEvents,
  type TrafficEvent,
} from '@somgov/shared'

const events: TrafficEvent[] = [
  { id: 'a', timestamp: 2, plateNumber: 'X1', vehicleId: null, taxStatus: null, confidence: null, evidenceImage: null, origin: 'standard' },
  { id: 'b', timestamp: 6, plateNumber: 'X2', vehicleId: null, taxStatus: null, confidence: null, evidenceImage: null, origin: 'standard' },
]

function run(times: number[]) {
  let state = newPlaybackState()
  const fired: string[] = []
  for (const t of times) {
    const step = advancePlayback(events, state, t)
    state = step.state
    fired.push(...step.fire.map((e) => e.id))
  }
  return fired
}

describe('standard event format', () => {
  it('accepts a valid file and sorts by timestamp', () => {
    const file = normalizeStandardEvents({
      sceneId: 'scene_km4',
      cameraId: 'camera_km4',
      events: [
        { id: 'e2', timestamp: 9 },
        { id: 'e1', timestamp: 3, plateNumber: 'P1', confidence: 0.9 },
      ],
    })
    assert.deepEqual(file.events.map((e) => e.id), ['e1', 'e2'])
    assert.equal(file.events[0].origin, 'standard')
  })

  it('rejects duplicate ids', () => {
    assert.throws(
      () => normalizeStandardEvents({ sceneId: 's', cameraId: 'c', events: [{ id: 'x', timestamp: 1 }, { id: 'x', timestamp: 2 }] }),
      TrafficEventFormatError,
    )
  })

  it('rejects negative or missing timestamps', () => {
    assert.throws(() => normalizeStandardEvents({ sceneId: 's', cameraId: 'c', events: [{ id: 'x', timestamp: -1 }] }), TrafficEventFormatError)
    assert.throws(() => normalizeStandardEvents({ sceneId: 's', cameraId: 'c', events: [{ id: 'x' }] }), TrafficEventFormatError)
  })

  it('requires sceneId and cameraId', () => {
    assert.throws(() => normalizeStandardEvents({ cameraId: 'c', events: [] }), TrafficEventFormatError)
    assert.throws(() => normalizeStandardEvents({ sceneId: 's', events: [] }), TrafficEventFormatError)
  })
})

describe('legacy adapter', () => {
  it('turns the first plate read per track into one event and does not mutate input', () => {
    const raw = {
      camera_id: 'cam-km4',
      fps: 25,
      frames: [
        { time_s: 0, detections: [{ track_id: 1, plate: null }] },
        { time_s: 1.2, detections: [{ track_id: 1, plate: 'ABC', plate_confidence: 0.8 }] },
        { time_s: 1.6, detections: [{ track_id: 1, plate: 'ABD', plate_confidence: 0.9 }, { track_id: 2, plate: 'Q' }] },
      ],
    }
    const snapshot = JSON.stringify(raw)
    const file = adaptLegacyTrafficJson(raw, 'scene-km4')
    assert.equal(JSON.stringify(raw), snapshot, 'source must not be modified')
    assert.equal(file.cameraId, 'cam-km4')
    assert.equal(file.events.length, 2)
    assert.equal(file.events[0].timestamp, 1.2)
    assert.equal(file.events[0].plateNumber, 'ABC')
    assert.equal(file.events[0].origin, 'legacy-track')
    assert.equal(new Set(file.events.map((e) => e.id)).size, 2)
  })

  it('handles files with no plate reads', () => {
    const file = adaptLegacyTrafficJson({ camera_id: 'c', frames: [{ time_s: 0, detections: [] }] }, 's')
    assert.deepEqual(file.events, [])
  })
})

describe('playback sync', () => {
  it('fires each event once when playback crosses its timestamp', () => {
    const times = [0.25, 0.5, 1, 2.1, 3, 5, 6.1, 7]
    assert.deepEqual(run(times), ['a', 'b'])
  })

  it('does not fire while the video is not advanced (paused)', () => {
    let state = newPlaybackState()
    state = advancePlayback(events, state, 1).state
    // paused: no calls for a long time, then resume at the same position
    const resumed = advancePlayback(events, state, 1.25)
    assert.deepEqual(resumed.fire, [])
  })

  it('re-arms events after a loop wrap', () => {
    const step = (from: number, to: number) => {
      const out: number[] = []
      for (let t = from; t <= to + 1e-9; t += 0.25) out.push(Number(t.toFixed(2)))
      return out
    }
    // one full cycle at normal speed (0.25 s ticks), then the video loops to 0 and plays again
    const cycle = [...step(0, 7)]
    const fired = run([...cycle, ...step(0, 7)])
    assert.deepEqual(fired, ['a', 'b', 'a', 'b'])
  })

  it('does not alert for events skipped by a forward seek', () => {
    let state = newPlaybackState()
    state = advancePlayback(events, state, 1).state
    const seek = advancePlayback(events, state, 10)
    assert.deepEqual(seek.fire, [])
    // and they do not fire later in the same cycle
    assert.deepEqual(advancePlayback(events, seek.state, 11).fire, [])
  })

  it('seeking back re-arms events ahead of the new position', () => {
    let state = newPlaybackState()
    state = advancePlayback(events, state, 1).state
    state = advancePlayback(events, state, 2.1).state // fires a
    state = advancePlayback(events, state, 1.5).state // seek back
    const again = advancePlayback(events, state, 2.2)
    assert.deepEqual(again.fire.map((e) => e.id), ['a'])
  })

  it('merge rejects duplicate ids across files', () => {
    const f1 = normalizeStandardEvents({ sceneId: 's1', cameraId: 'c1', events: [{ id: 'same', timestamp: 1 }] })
    const f2 = normalizeStandardEvents({ sceneId: 's2', cameraId: 'c2', events: [{ id: 'same', timestamp: 2 }] })
    assert.throws(() => mergeTimelines([f1, f2]), TrafficEventFormatError)
  })
})
