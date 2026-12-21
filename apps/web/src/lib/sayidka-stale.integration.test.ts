import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sampleTrackAtTime, visibleTracksAtTime } from './vision-timeline'
import type { VisionTracksFile } from '@/components/vision-overlay'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const TRACKS = path.join(
  ROOT,
  'data/object-store/videos/vscn-b716cec8-0913-4fde-a483-f80338c95c9d/tracks.json',
)

function loadSayidka(): VisionTracksFile {
  const file = JSON.parse(readFileSync(TRACKS, 'utf8')) as VisionTracksFile
  const tax: Record<string, string> = {
    M68801: 'GREEN',
    M7A937: 'GREEN',
    'AI-5370': 'RED',
  }
  for (const tr of file.tracks) {
    if (tr.plate && tax[tr.plate]) tr.tax_status = tax[tr.plate]
  }
  return file
}

describe('Sayidka stale plate / late OCR (real tracks.json)', () => {
  const file = loadSayidka()
  const m68801 = file.tracks.find((t) => t.track_id === 41)!
  const m7a937 = file.tracks.find((t) => t.track_id === 35)!

  it('M68801 plate/tax never appear before OCR evidence (no frame-before-plate)', () => {
    assert.ok(m68801?.plate === 'M68801')
    const before = visibleTracksAtTime(file, 10.5)
    const hitBefore = before.find((r) => r.track.track_id === 41)
    if (hitBefore) {
      assert.equal(hitBefore.showPlate, false)
      assert.equal(hitBefore.showTax, false)
    }
    const atOcr = visibleTracksAtTime(file, 13.0)
    const hit = atOcr.find((r) => r.track.track_id === 41)
    assert.ok(hit, 'vehicle visible at OCR')
    assert.equal(hit!.showPlate, true)
    assert.equal(hit!.showTax, true)
  })

  it('M68801 plate + tax expire after track end (no stale label)', () => {
    const end = Number(m68801.frames.at(-1)!.time_s)
    const after = visibleTracksAtTime(file, end + 0.5)
    assert.equal(
      after.find((r) => r.track.track_id === 41),
      undefined,
    )
    // No other track may wear M68801
    for (const r of after) {
      assert.notEqual(r.showPlate && r.track.plate, 'M68801')
    }
  })

  it('plate ROI moves with vehicle (not absolute evidence x)', () => {
    const at = visibleTracksAtTime(file, 13)
    const hit = at.find((r) => r.track.track_id === 41 && r.showPlate)
    assert.ok(hit?.plateBbox)
    const abs = m68801.plate_evidence!.plate_bbox!
    // After fit+relative transform, plate box must stay near the vehicle box
    const vehCx = hit!.bbox.x + hit!.bbox.w / 2
    const plateCx = hit!.plateBbox!.x + hit!.plateBbox!.w / 2
    assert.ok(Math.abs(plateCx - vehCx) < hit!.bbox.w, 'plate must sit on vehicle')
    // Absolute evidence plate x is not required to equal current (car moved)
    void abs
  })

  it('no plate/tax in mid-gap for M7A937 (5s holes)', () => {
    // Gap 12 → 17.5
    const mid = visibleTracksAtTime(file, 14.5)
    assert.equal(
      mid.find((r) => r.track.track_id === 35),
      undefined,
    )
  })

  it('seeking after M7A937 OCR does not keep plate forever', () => {
    const late = visibleTracksAtTime(file, 26)
    const hit = late.find((r) => r.track.track_id === 35)
    if (hit) {
      assert.equal(hit.showPlate, false, 'plate text must not linger 3s+ after OCR')
    }
  })
})

describe('Sayidka vehicle bbox lifecycle (real tracks.json)', () => {
  const file = loadSayidka()
  const track41 = file.tracks.find((t) => t.track_id === 41)!
  const track5 = file.tracks.find((t) => t.track_id === 5)!
  const track94 = file.tracks.find((t) => t.track_id === 94)!
  const track101 = file.tracks.find((t) => t.track_id === 101)!

  it('track 41: no box before first observation; box at first sample', () => {
    const first = Number(track41.frames[0]!.time_s)
    assert.equal(sampleTrackAtTime(track41, first - 0.2), null)
    const atFirst = sampleTrackAtTime(track41, first)
    assert.ok(atFirst)
    assert.equal(visibleTracksAtTime(file, first).some((r) => r.track.track_id === 41), true)
  })

  it('track 41: interpolates only inside short coherent gaps; hides 2s hole', () => {
    // Real observations: 10.5 then 12.5 — must not invent a continuous mid-gap box
    assert.ok(sampleTrackAtTime(track41, 10.5))
    assert.equal(sampleTrackAtTime(track41, 11.5), null)
    assert.ok(sampleTrackAtTime(track41, 12.5))
  })

  it('track 41: no fabricated box in 1.5s hole 6.5→8.0 (root-cause regression)', () => {
    assert.ok(sampleTrackAtTime(track41, 6.5))
    assert.equal(sampleTrackAtTime(track41, 7.0), null)
    assert.equal(sampleTrackAtTime(track41, 7.5), null)
    assert.ok(sampleTrackAtTime(track41, 8.0))
  })

  it('track 41: no box after last observation', () => {
    const last = Number(track41.frames.at(-1)!.time_s)
    assert.ok(sampleTrackAtTime(track41, last))
    assert.equal(sampleTrackAtTime(track41, last + 0.2), null)
  })

  it('track 5: large 15s gap never fabricates a continuous track', () => {
    assert.ok(sampleTrackAtTime(track5, 3.5))
    assert.equal(sampleTrackAtTime(track5, 10.0), null)
    assert.ok(sampleTrackAtTime(track5, 19.0))
  })

  it('expired track 94 never attaches when track 101 enters same area', () => {
    assert.equal(sampleTrackAtTime(track94, 21.0), null)
    const rows = visibleTracksAtTime(file, 21.0)
    assert.ok(rows.some((r) => r.track.track_id === 101))
    assert.ok(!rows.some((r) => r.track.track_id === 94))
  })

  it('missing OCR still renders vehicle boxes (track without plate)', () => {
    const unplated = file.tracks.find((t) => !t.plate && (t.frames?.length || 0) >= 2)!
    const t = Number(unplated.frames[0]!.time_s)
    const rows = visibleTracksAtTime(file, t)
    const hit = rows.find((r) => r.track.track_id === unplated.track_id)
    assert.ok(hit, 'unplated vehicle must still show a box')
    assert.equal(hit!.showPlate, false)
  })
})
