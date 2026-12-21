import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  fitVehicleBbox,
  isExitingFrame,
  isVehicleClearlyVisible,
  plateBelongsAtTime,
  plateBboxForVehicle,
  sampleTrackAtTime,
  smoothDisplayBbox,
  suppressDuplicateTracks,
  taxBelongsAtTime,
  visibleTracksAtTime,
  type VisibleTrack,
} from './vision-timeline'

describe('fitVehicleBbox', () => {
  it('caps height/width and keeps the bumper (plate zone), not the canopy', () => {
    const input = { x: 0.47, y: 0.12, w: 0.35, h: 0.78 }
    const fitted = fitVehicleBbox(input, input, 'car')
    assert.ok(fitted.h <= 0.42 + 1e-6, `expected h<=0.42 got ${fitted.h}`)
    assert.ok(fitted.w <= 0.28 + 1e-6, `expected w<=0.28 got ${fitted.w}`)
    // Horizontal center stable
    const inCx = input.x + input.w / 2
    const outCx = fitted.x + fitted.w / 2
    assert.ok(Math.abs(outCx - inCx) < 0.08, `center drifted ${outCx - inCx}`)
    // Bottom (plate) preserved — top trimmed
    const inBottom = input.y + input.h
    const outBottom = fitted.y + fitted.h
    assert.ok(Math.abs(outBottom - inBottom) < 0.05, `bumper drifted ${outBottom - inBottom}`)
    assert.ok(fitted.y > input.y - 1e-6, 'must trim from top, not bottom')
  })

  it('modestly widens extreme windshield slivers without pavement spill', () => {
    const skinny = { x: 0.7, y: 0.1, w: 0.08, h: 0.55 }
    const fitted = fitVehicleBbox(skinny, skinny, 'truck')
    assert.ok(fitted.w >= skinny.w, 'expected not narrower')
    assert.ok(fitted.w <= 0.34 + 1e-6, 'must not invent a huge empty box')
    assert.ok(fitted.h / fitted.w <= 1.7)
  })
})

describe('plateBelongsAtTime', () => {
  const track = {
    track_id: 35,
    plate: 'M7A937',
    class: 'car',
    tax_status: 'GREEN',
    plate_evidence: {
      time_s: 17.5,
      frame: 526,
      bbox: { x: 0.64, y: 0.16, w: 0.2, h: 0.45 },
    },
    frames: [],
  }

  it('traces plate view near OCR; hides when plate/car not in view', () => {
    const withFrames = {
      ...track,
      frames: [
        { frame: 500, time_s: 17.0, bbox: { x: 0.6, y: 0.16, w: 0.2, h: 0.4 } },
        { frame: 520, time_s: 17.5, bbox: { x: 0.58, y: 0.16, w: 0.22, h: 0.42 } },
        { frame: 540, time_s: 18.0, bbox: { x: 0.56, y: 0.16, w: 0.22, h: 0.42 } },
        { frame: 560, time_s: 18.5, bbox: { x: 0.54, y: 0.16, w: 0.22, h: 0.42 } },
        { frame: 600, time_s: 22.0, bbox: { x: 0.4, y: 0.18, w: 0.25, h: 0.45 } },
      ],
    }
    const atEvidence = fitVehicleBbox(track.plate_evidence!.bbox!, null, 'car')
    // At OCR moment — plate shown
    assert.equal(plateBelongsAtTime(withFrames, 17.5, atEvidence), true)
    // Shortly after while plate still readable (≤1.0s follow)
    assert.equal(
      plateBelongsAtTime(
        withFrames,
        18.3,
        fitVehicleBbox({ x: 0.55, y: 0.16, w: 0.22, h: 0.42 }, null, 'car'),
      ),
      true,
    )
    // Long after OCR — plate view gone even if car body remains
    assert.equal(
      plateBelongsAtTime(
        withFrames,
        20.5,
        fitVehicleBbox({ x: 0.45, y: 0.16, w: 0.22, h: 0.42 }, null, 'car'),
      ),
      false,
    )
    // Before plate is shown / car not found yet — hidden
    assert.equal(plateBelongsAtTime(withFrames, 16.0, atEvidence), false)
    // Edge ghost — hide
    assert.equal(
      plateBelongsAtTime(withFrames, 17.6, fitVehicleBbox({ x: 0.02, y: 0.2, w: 0.15, h: 0.3 }, null, 'car')),
      false,
    )
    // Past last detection — car gone, hide
    assert.equal(plateBelongsAtTime(withFrames, 23.0, atEvidence), false)
  })

  it('never invents a plate label without OCR evidence', () => {
    assert.equal(
      plateBelongsAtTime(
        { track_id: 9, plate: 'M68801', frames: [], tax_status: 'GREEN' },
        13,
        { x: 0.4, y: 0.2, w: 0.25, h: 0.35 },
      ),
      false,
    )
  })

  it('does not paint tax color on peeking edge ghosts', () => {
    assert.equal(isVehicleClearlyVisible({ x: 0.92, y: 0.2, w: 0.07, h: 0.12 }), false)
    assert.equal(
      plateBelongsAtTime(track, 17.5, { x: 0.93, y: 0.25, w: 0.06, h: 0.1 }),
      false,
    )
  })

  it('forces blue on exiting cars even inside the time window', () => {
    assert.equal(isExitingFrame({ x: 0.9, y: 0.2, w: 0.12, h: 0.25 }, null), true)
    assert.equal(plateBelongsAtTime(track, 17.6, { x: 0.9, y: 0.2, w: 0.12, h: 0.25 }), false)
  })

  it('rejects extreme area ID switches onto another car', () => {
    // Tiny ghost vs evidence area → different vehicle / bad ID switch
    const tiny = { x: 0.7, y: 0.2, w: 0.03, h: 0.04 }
    assert.equal(plateBelongsAtTime(track, 17.5, tiny), false)
  })
})

describe('taxBelongsAtTime', () => {
  const track = {
    track_id: 35,
    plate: 'M7A937',
    class: 'car',
    tax_status: 'GREEN',
    plate_evidence: {
      time_s: 17.5,
      frame: 526,
      bbox: { x: 0.64, y: 0.16, w: 0.2, h: 0.45 },
    },
    frames: [
      { frame: 500, time_s: 17.0, bbox: { x: 0.6, y: 0.16, w: 0.2, h: 0.4 } },
      { frame: 520, time_s: 17.5, bbox: { x: 0.58, y: 0.16, w: 0.22, h: 0.42 } },
      { frame: 560, time_s: 18.5, bbox: { x: 0.5, y: 0.17, w: 0.22, h: 0.4 } },
      { frame: 600, time_s: 19.0, bbox: { x: 0.45, y: 0.17, w: 0.22, h: 0.4 } },
      { frame: 700, time_s: 24.0, bbox: { x: 0.35, y: 0.18, w: 0.22, h: 0.4 } },
    ],
  }

  it('never paints GREEN before the plate is OCR-visible', () => {
    const box = fitVehicleBbox(track.plate_evidence.bbox, null, 'car')
    assert.equal(taxBelongsAtTime(track, 16.0, box), false)
    assert.equal(plateBelongsAtTime(track, 16.0, box), false)
  })

  it('tax follows vehicle after OCR; plate text may expire sooner (REPORT.md)', () => {
    const atOcr = fitVehicleBbox(track.plate_evidence.bbox, null, 'car')
    assert.equal(plateBelongsAtTime(track, 17.5, atOcr), true)
    assert.equal(taxBelongsAtTime(track, 17.5, atOcr), true)
    const later = fitVehicleBbox({ x: 0.48, y: 0.17, w: 0.22, h: 0.4 }, null, 'car')
    // After plate-text follow — label may be off; tax stays while vehicle sample alive
    assert.equal(plateBelongsAtTime(track, 19.0, later), false)
    assert.equal(taxBelongsAtTime(track, 19.0, later), true)
  })

  it('hides tax when the car leaves / is gone past last detection', () => {
    const box = fitVehicleBbox({ x: 0.4, y: 0.18, w: 0.22, h: 0.4 }, null, 'car')
    assert.equal(taxBelongsAtTime(track, 26.0, box), false)
  })

  it('stays blue when tax_status is missing or GRAY', () => {
    const box = fitVehicleBbox(track.plate_evidence.bbox, null, 'car')
    assert.equal(taxBelongsAtTime({ ...track, tax_status: null }, 17.5, box), false)
    assert.equal(taxBelongsAtTime({ ...track, tax_status: 'GRAY' }, 17.5, box), false)
  })
})

describe('sampleTrackAtTime + smoothDisplayBbox', () => {
  it('interpolates between sparse samples so the box follows', () => {
    const track = {
      track_id: 1,
      frames: [
        { frame: 1, time_s: 10, bbox: { x: 0.1, y: 0.2, w: 0.1, h: 0.2 } },
        { frame: 2, time_s: 10.5, bbox: { x: 0.3, y: 0.2, w: 0.1, h: 0.2 } },
      ],
    }
    const mid = sampleTrackAtTime(track, 10.25)
    assert.ok(mid)
    assert.ok(Math.abs(mid!.bbox.x - 0.2) < 1e-6)
  })

  it('does not paint a frame before the car is detected', () => {
    const track = {
      track_id: 41,
      frames: [
        { frame: 1, time_s: 10.0, bbox: { x: 0.8, y: 0.2, w: 0.15, h: 0.3 } },
        { frame: 2, time_s: 10.5, bbox: { x: 0.75, y: 0.2, w: 0.16, h: 0.32 } },
      ],
    }
    assert.equal(sampleTrackAtTime(track, 9.85), null)
  })

  it('hides the frame when the car is gone past last detection', () => {
    const track = {
      track_id: 41,
      frames: [
        { frame: 1, time_s: 10.0, bbox: { x: 0.8, y: 0.2, w: 0.15, h: 0.3 } },
        { frame: 2, time_s: 10.5, bbox: { x: 0.75, y: 0.2, w: 0.16, h: 0.32 } },
      ],
    }
    assert.equal(sampleTrackAtTime(track, 10.6), null)
  })

  it('does not bridge long empty-road holes (car hidden → no frame)', () => {
    const track = {
      track_id: 35,
      frames: [
        { frame: 1, time_s: 12.0, bbox: { x: 0.66, y: 0.18, w: 0.17, h: 0.35 } },
        { frame: 2, time_s: 17.5, bbox: { x: 0.64, y: 0.16, w: 0.2, h: 0.45 } },
      ],
    }
    assert.equal(sampleTrackAtTime(track, 14.5), null)
  })

  it('does not keep a stale box after the last sample (EXPIRED)', () => {
    const track = {
      track_id: 41,
      frames: [{ frame: 1, time_s: 10.0, bbox: { x: 0.4, y: 0.2, w: 0.2, h: 0.3 } }],
    }
    assert.equal(sampleTrackAtTime(track, 10.2), null)
  })

  it('does not bridge teleport holes onto empty road', () => {
    const track = {
      track_id: 9,
      frames: [
        { frame: 1, time_s: 10, bbox: { x: 0.05, y: 0.2, w: 0.1, h: 0.2 } },
        { frame: 2, time_s: 12, bbox: { x: 0.85, y: 0.2, w: 0.1, h: 0.2 } },
      ],
    }
    assert.equal(sampleTrackAtTime(track, 11), null)
  })

  it('EMA is identity — no lag behind the car', () => {
    const a = { x: 0.1, y: 0.1, w: 0.1, h: 0.1 }
    const b = { x: 0.12, y: 0.1, w: 0.1, h: 0.1 }
    const sm = smoothDisplayBbox(a, b, 0.5)
    assert.equal(sm.x, b.x)
    assert.equal(sm.y, b.y)
  })

  it('does not fabricate a continuous track across a 2s observation gap', () => {
    // Real Sayidka failure mode: track 41 had 10.5→12.5 bridged as a ghost box
    const track = {
      track_id: 41,
      frames: [
        { frame: 1, time_s: 10.5, bbox: { x: 0.75, y: 0.15, w: 0.23, h: 0.45 }, confidence: 0.8 },
        { frame: 2, time_s: 12.5, bbox: { x: 0.71, y: 0.15, w: 0.26, h: 0.5 }, confidence: 0.85 },
      ],
    }
    assert.ok(sampleTrackAtTime(track, 10.5), 'at first observation')
    assert.ok(sampleTrackAtTime(track, 12.5), 'at last observation')
    assert.equal(sampleTrackAtTime(track, 11.5), null, 'mid 2s gap must stay empty')
  })

  it('does not fabricate across a 1.5s hole (proven track 41 @ 6.5→8.0)', () => {
    const track = {
      track_id: 41,
      frames: [
        { frame: 196, time_s: 6.5, bbox: { x: 0.84, y: 0.22, w: 0.14, h: 0.23 }, confidence: 0.7 },
        { frame: 241, time_s: 8.0, bbox: { x: 0.82, y: 0.14, w: 0.17, h: 0.41 }, confidence: 0.8 },
      ],
    }
    assert.ok(sampleTrackAtTime(track, 6.5))
    assert.ok(sampleTrackAtTime(track, 8.0))
    assert.equal(sampleTrackAtTime(track, 7.0), null, 'no box without observation')
    assert.equal(sampleTrackAtTime(track, 7.5), null, 'no box without observation')
  })
})

describe('vehicle bounding-box track lifecycle', () => {
  const trackA = {
    track_id: 41,
    plate: null as string | null,
    class: 'car',
    frames: [
      { frame: 1, time_s: 10.0, bbox: { x: 0.7, y: 0.2, w: 0.18, h: 0.32 }, confidence: 0.9 },
      { frame: 2, time_s: 10.5, bbox: { x: 0.65, y: 0.2, w: 0.2, h: 0.34 }, confidence: 0.9 },
      { frame: 3, time_s: 11.0, bbox: { x: 0.6, y: 0.2, w: 0.22, h: 0.36 }, confidence: 0.88 },
    ],
  }

  it('1. before first observation: no box', () => {
    assert.equal(sampleTrackAtTime(trackA, 9.9), null)
    assert.equal(visibleTracksAtTime({ fps: 30, tracks: [trackA] }, 9.9).length, 0)
  })

  it('2. at first observation: correct box', () => {
    const s = sampleTrackAtTime(trackA, 10.0)
    assert.ok(s)
    assert.ok(Math.abs(s!.bbox.x - 0.7) < 1e-6)
    const rows = visibleTracksAtTime({ fps: 30, tracks: [trackA] }, 10.0)
    assert.equal(rows.length, 1)
    assert.equal(rows[0]!.track.track_id, 41)
  })

  it('3. between valid observations: same-track interpolation', () => {
    const mid = sampleTrackAtTime(trackA, 10.25)
    assert.ok(mid)
    assert.ok(Math.abs(mid!.bbox.x - 0.675) < 1e-6)
    assert.equal(
      visibleTracksAtTime({ fps: 30, tracks: [trackA] }, 10.25)[0]!.track.track_id,
      41,
    )
  })

  it('4. at last valid observation: correct box', () => {
    const s = sampleTrackAtTime(trackA, 11.0)
    assert.ok(s)
    assert.ok(Math.abs(s!.bbox.x - 0.6) < 1e-6)
  })

  it('5. after track expiration: no box', () => {
    assert.equal(sampleTrackAtTime(trackA, 11.2), null)
    assert.equal(visibleTracksAtTime({ fps: 30, tracks: [trackA] }, 11.2).length, 0)
  })

  it('6. second vehicle in same area: expired box never attaches', () => {
    const expired = {
      track_id: 94,
      class: 'truck',
      frames: [
        { frame: 1, time_s: 18.5, bbox: { x: 0.75, y: 0.12, w: 0.16, h: 0.7 }, confidence: 0.8 },
        { frame: 2, time_s: 19.0, bbox: { x: 0.72, y: 0.12, w: 0.15, h: 0.68 }, confidence: 0.8 },
      ],
    }
    const entering = {
      track_id: 101,
      class: 'truck',
      plate: 'AI-5370',
      frames: [
        { frame: 1, time_s: 21.0, bbox: { x: 0.74, y: 0.12, w: 0.17, h: 0.78 }, confidence: 0.9 },
        { frame: 2, time_s: 21.5, bbox: { x: 0.72, y: 0.11, w: 0.16, h: 0.75 }, confidence: 0.9 },
      ],
    }
    const file = { fps: 30, tracks: [expired, entering] }
    // After 94 expires, its box is gone even where 101 will later appear
    assert.equal(sampleTrackAtTime(expired, 21.0), null)
    const atEnter = visibleTracksAtTime(file, 21.0)
    assert.equal(atEnter.length, 1)
    assert.equal(atEnter[0]!.track.track_id, 101)
    assert.ok(!atEnter.some((r) => r.track.track_id === 94))
  })

  it('7. missing OCR: vehicle box still renders', () => {
    const noPlate = { ...trackA, plate: null, tax_status: null, plate_evidence: null }
    const rows = visibleTracksAtTime({ fps: 30, tracks: [noPlate] }, 10.5)
    assert.equal(rows.length, 1)
    assert.equal(rows[0]!.track.track_id, 41)
    assert.equal(rows[0]!.showPlate, false)
    assert.equal(rows[0]!.showTax, false)
    assert.ok(rows[0]!.bbox.w > 0.02)
  })

  it('8. large observation gap: no fabricated continuous track', () => {
    const gapped = {
      track_id: 5,
      class: 'car',
      frames: [
        { frame: 1, time_s: 3.5, bbox: { x: 0.25, y: 0.22, w: 0.14, h: 0.27 }, confidence: 0.7 },
        { frame: 2, time_s: 19.0, bbox: { x: 0.46, y: 0.17, w: 0.17, h: 0.37 }, confidence: 0.7 },
      ],
    }
    assert.ok(sampleTrackAtTime(gapped, 3.5))
    assert.ok(sampleTrackAtTime(gapped, 19.0))
    assert.equal(sampleTrackAtTime(gapped, 10.0), null)
    assert.equal(visibleTracksAtTime({ fps: 30, tracks: [gapped] }, 10.0).length, 0)
  })

  it('9. crossing vehicles keep distinct track IDs', () => {
    const a = {
      track_id: 10,
      class: 'car',
      frames: [
        { frame: 1, time_s: 5.0, bbox: { x: 0.1, y: 0.2, w: 0.2, h: 0.3 }, confidence: 0.9 },
        { frame: 2, time_s: 5.5, bbox: { x: 0.4, y: 0.2, w: 0.2, h: 0.3 }, confidence: 0.9 },
        { frame: 3, time_s: 6.0, bbox: { x: 0.7, y: 0.2, w: 0.2, h: 0.3 }, confidence: 0.9 },
      ],
    }
    const b = {
      track_id: 11,
      class: 'car',
      frames: [
        { frame: 1, time_s: 5.0, bbox: { x: 0.7, y: 0.2, w: 0.2, h: 0.3 }, confidence: 0.9 },
        { frame: 2, time_s: 5.5, bbox: { x: 0.4, y: 0.2, w: 0.2, h: 0.3 }, confidence: 0.85 },
        { frame: 3, time_s: 6.0, bbox: { x: 0.1, y: 0.2, w: 0.2, h: 0.3 }, confidence: 0.9 },
      ],
    }
    const mid = visibleTracksAtTime({ fps: 30, tracks: [a, b] }, 5.5)
    // Overlap may suppress one duplicate body — remaining id must still be 10 or 11, never swapped labels fabricated
    assert.ok(mid.every((r) => r.track.track_id === 10 || r.track.track_id === 11))
    const early = visibleTracksAtTime({ fps: 30, tracks: [a, b] }, 5.0)
    assert.ok(early.some((r) => r.track.track_id === 10))
    assert.ok(early.some((r) => r.track.track_id === 11))
  })

  it('10. video timeline uses observation time_s (no future obs before first)', () => {
    const track = {
      track_id: 7,
      frames: [
        { frame: 100, time_s: 10.0, bbox: { x: 0.4, y: 0.2, w: 0.2, h: 0.3 }, confidence: 0.8 },
        { frame: 115, time_s: 10.5, bbox: { x: 0.42, y: 0.2, w: 0.2, h: 0.3 }, confidence: 0.8 },
      ],
    }
    // 9.99 must not pull the future 10.0 observation
    assert.equal(sampleTrackAtTime(track, 9.99), null)
    assert.ok(sampleTrackAtTime(track, 10.0))
  })

  it('11. non-uniform sample spacing still respects lifetime', () => {
    const track = {
      track_id: 8,
      frames: [
        { frame: 1, time_s: 1.0, bbox: { x: 0.2, y: 0.2, w: 0.15, h: 0.25 }, confidence: 0.8 },
        { frame: 2, time_s: 1.4, bbox: { x: 0.25, y: 0.2, w: 0.15, h: 0.25 }, confidence: 0.8 },
        { frame: 3, time_s: 3.0, bbox: { x: 0.5, y: 0.2, w: 0.15, h: 0.25 }, confidence: 0.8 },
      ],
    }
    assert.ok(sampleTrackAtTime(track, 1.2))
    assert.equal(sampleTrackAtTime(track, 2.0), null, '1.6s hole must stay empty')
    assert.ok(sampleTrackAtTime(track, 3.0))
  })

  it('12. expired track cannot reactivate via later observation of another segment', () => {
    // Same ByteTrack id reused after long hole — UI must not paint mid-gap continuity
    const reused = {
      track_id: 5,
      frames: [
        { frame: 1, time_s: 1.0, bbox: { x: 0.2, y: 0.2, w: 0.15, h: 0.25 }, confidence: 0.7 },
        { frame: 2, time_s: 1.5, bbox: { x: 0.22, y: 0.2, w: 0.15, h: 0.25 }, confidence: 0.7 },
        { frame: 3, time_s: 20.0, bbox: { x: 0.6, y: 0.2, w: 0.2, h: 0.3 }, confidence: 0.7 },
        { frame: 4, time_s: 20.5, bbox: { x: 0.62, y: 0.2, w: 0.2, h: 0.3 }, confidence: 0.7 },
      ],
    }
    assert.ok(sampleTrackAtTime(reused, 1.5))
    assert.equal(sampleTrackAtTime(reused, 1.6), null)
    assert.equal(sampleTrackAtTime(reused, 10.0), null)
    assert.ok(sampleTrackAtTime(reused, 20.0))
  })
})

describe('plateBboxForVehicle', () => {
  it('moves plate ROI with the vehicle — never absolute evidence coords', () => {
    const track = {
      track_id: 41,
      plate: 'M68801',
      class: 'car',
      plate_evidence: {
        time_s: 13,
        bbox: { x: 0.5, y: 0.2, w: 0.3, h: 0.5 },
        plate_bbox: { x: 0.58, y: 0.45, w: 0.14, h: 0.08 },
      },
      frames: [],
    }
    const moved = { x: 0.2, y: 0.25, w: 0.3, h: 0.5 }
    const pb = plateBboxForVehicle(track, moved)
    assert.ok(pb)
    // Relative x: (0.58-0.5)/0.3 = 0.267 → 0.2 + 0.267*0.3 ≈ 0.28
    assert.ok(Math.abs(pb!.x - 0.28) < 0.02, `got ${pb!.x}`)
    assert.ok(pb!.x < 0.5, 'must not stay at absolute evidence x')
  })

  it('rejects canopy/ad plate ROIs (too high on the body)', () => {
    const track = {
      track_id: 41,
      plate: 'M68801',
      class: 'car',
      plate_evidence: {
        time_s: 13,
        bbox: { x: 0.5, y: 0.2, w: 0.3, h: 0.5 },
        plate_bbox: { x: 0.55, y: 0.22, w: 0.12, h: 0.06 }, // relY ≈ 0.04 canopy
      },
      frames: [],
    }
    assert.equal(plateBboxForVehicle(track, { x: 0.5, y: 0.2, w: 0.3, h: 0.5 }), null)
  })

  it('never shows plate/tax before OCR evidence time', () => {
    const track = {
      track_id: 41,
      plate: 'M68801',
      class: 'car',
      tax_status: 'GREEN',
      plate_evidence: {
        time_s: 13,
        bbox: { x: 0.63, y: 0.14, w: 0.36, h: 0.71 },
      },
      frames: [
        { frame: 1, time_s: 10.5, bbox: { x: 0.75, y: 0.15, w: 0.22, h: 0.45 }, confidence: 0.6 },
        { frame: 2, time_s: 13.0, bbox: { x: 0.63, y: 0.14, w: 0.36, h: 0.71 }, confidence: 0.9 },
      ],
    }
    const box = fitVehicleBbox({ x: 0.75, y: 0.15, w: 0.22, h: 0.45 }, null, 'car')
    assert.equal(plateBelongsAtTime(track, 10.5, box), false)
    assert.equal(taxBelongsAtTime(track, 10.5, box), false)
  })
})

describe('visibleTracksAtTime frames', () => {
  it('shows car frames in view; plate text only while readable; tax follows; nothing when gone', () => {
    const file = {
      fps: 30,
      tracks: [
        {
          track_id: 1,
          plate: null,
          class: 'car',
          frames: [
            { frame: 1, time_s: 10, bbox: { x: 0.15, y: 0.25, w: 0.18, h: 0.28 }, confidence: 0.9 },
            { frame: 2, time_s: 10.5, bbox: { x: 0.14, y: 0.25, w: 0.18, h: 0.28 }, confidence: 0.9 },
          ],
        },
        {
          track_id: 41,
          plate: 'M68801',
          class: 'car',
          tax_status: 'GREEN',
          plate_evidence: {
            time_s: 10.2,
            bbox: { x: 0.4, y: 0.2, w: 0.22, h: 0.4 },
          },
          frames: [
            { frame: 1, time_s: 10, bbox: { x: 0.42, y: 0.18, w: 0.22, h: 0.4 }, confidence: 0.9 },
            { frame: 2, time_s: 10.5, bbox: { x: 0.4, y: 0.18, w: 0.22, h: 0.4 }, confidence: 0.9 },
            { frame: 3, time_s: 11.0, bbox: { x: 0.38, y: 0.18, w: 0.22, h: 0.4 }, confidence: 0.9 },
            { frame: 4, time_s: 12.0, bbox: { x: 0.35, y: 0.18, w: 0.22, h: 0.4 }, confidence: 0.9 },
            { frame: 5, time_s: 13.0, bbox: { x: 0.32, y: 0.18, w: 0.22, h: 0.4 }, confidence: 0.9 },
          ],
        },
      ],
    }
    const atPlate = visibleTracksAtTime(file, 10.2)
    assert.ok(atPlate.length >= 1)
    const plated = atPlate.find((r) => r.track.track_id === 41)
    assert.ok(plated)
    assert.equal(plated!.showPlate, true)
    assert.equal(plated!.showTax, true)

    // After plate-text window — blue box + tax may remain; plate label off
    const later = visibleTracksAtTime(file, 13.0)
    const platedLater = later.find((r) => r.track.track_id === 41)
    assert.ok(platedLater)
    assert.equal(platedLater!.showPlate, false)
    assert.equal(platedLater!.showTax, true)

    // Before / after cars → nothing
    assert.equal(visibleTracksAtTime(file, 9).length, 0)
    assert.equal(visibleTracksAtTime(file, 20).length, 0)
  })
})

describe('suppressDuplicateTracks', () => {
  it('keeps distinct plated vehicles and drops blue ghosts', () => {
    const rows: VisibleTrack[] = [
      {
        track: { track_id: 1, plate: 'M7A937', frames: [] },
        time_s: 23,
        bbox: { x: 0.4, y: 0.2, w: 0.3, h: 0.35 },
        showPlate: true,
        showTax: true,
        confidence: 0.9,
      },
      {
        track: { track_id: 2, plate: 'AI-5370', frames: [] },
        time_s: 23,
        bbox: { x: 0.72, y: 0.2, w: 0.2, h: 0.3 },
        showPlate: true,
        showTax: true,
        confidence: 0.85,
      },
      {
        track: { track_id: 3, plate: null, frames: [] },
        time_s: 23,
        bbox: { x: 0.45, y: 0.22, w: 0.25, h: 0.3 },
        showPlate: false,
        showTax: false,
        confidence: 0.5,
      },
    ]
    const kept = suppressDuplicateTracks(rows)
    assert.equal(kept.length, 2)
    assert.deepEqual(
      kept.map((r) => r.track.track_id).sort((a, b) => a - b),
      [1, 2],
    )
  })

  it('drops a second plate label glued onto the same car body', () => {
    const rows: VisibleTrack[] = [
      {
        track: { track_id: 1, plate: 'AI-5370', frames: [] },
        time_s: 11,
        bbox: { x: 0.35, y: 0.2, w: 0.35, h: 0.4 },
        showPlate: true,
        showTax: true,
        confidence: 0.9,
      },
      {
        track: { track_id: 2, plate: 'M7A937', frames: [] },
        time_s: 11,
        bbox: { x: 0.37, y: 0.22, w: 0.32, h: 0.36 },
        showPlate: true,
        showTax: true,
        confidence: 0.7,
      },
    ]
    const kept = suppressDuplicateTracks(rows)
    assert.equal(kept.length, 1)
    assert.equal(kept[0]!.track.track_id, 1)
  })

  it('keeps side-by-side plated cars (bajaj + SUV)', () => {
    const rows: VisibleTrack[] = [
      {
        track: { track_id: 35, plate: 'M7A937', frames: [] },
        time_s: 23,
        bbox: { x: 0.45, y: 0.15, w: 0.32, h: 0.42 },
        sourceBbox: { x: 0.48, y: 0.12, w: 0.35, h: 0.78 },
        showPlate: true,
        showTax: true,
        confidence: 0.9,
      },
      {
        track: { track_id: 101, plate: 'AI-5370', frames: [] },
        time_s: 23,
        bbox: { x: 0.52, y: 0.12, w: 0.3, h: 0.45 },
        sourceBbox: { x: 0.67, y: 0.11, w: 0.16, h: 0.65 },
        showPlate: true,
        showTax: true,
        confidence: 0.85,
      },
    ]
    const kept = suppressDuplicateTracks(rows)
    assert.equal(kept.length, 2)
  })
})
