import type { VisionTrack, VisionTracksFile } from '@/components/vision-overlay'

/** Shared sync window so Traffic stats match VisionOverlay boxes on the same frame. */
export const VISION_TIME_WINDOW_SEC = 0.35

/**
 * Plate/tax may only paint when a real keyframe is this close.
 * Blocks labels on empty-road interpolation mid-gap.
 */
export const PLATE_KEYFRAME_MAX_SEC = 0.55

/** Small clock slack before OCR evidence (never paint plate before recognition). */
export const PLATE_EVIDENCE_TIME_SEC = 0.05

/**
 * Plate TEXT follow after OCR. Tax uses a separate longer lifecycle (taxBelongsAtTime).
 * Keep text short to avoid stale labels; vehicle blue boxes are OCR-independent.
 */
export const PLATE_FOLLOW_MAX_SEC = 1.0

/** Min fitted area for a plate label (plate too small / far = not in view). */
export const PLATE_MIN_AREA = 0.035

/** Drop ghost/duplicate boxes that heavily overlap a stronger track. */
export const DUPLICATE_IOU_THRESH = 0.28

/**
 * Two plated labels on the SAME body only — side-by-side bajaj+SUV must both stay.
 */
export const PLATED_DUP_IOU_THRESH = 0.45

/**
 * Interpolate ONLY within one sample period (tracks.json sampleFps≈2 → 0.5s).
 * Proven root cause: bridging/lerping across 1.0–1.5s holes fabricated boxes at
 * times with no observation (Sayidka track 41 @ t=7.0/7.5 between obs 6.5 and 8.0).
 */
export const INTERP_MAX_GAP_SEC = 0.55

/**
 * Bridging disabled. Occlusion holes stay empty — never invent a continuous track
 * that attaches an expired geometry to empty road or a later vehicle.
 */
export const INTERP_BRIDGE_MAX_SEC = 0

/** Retained for tests / diagnostics (bridge path is off when max is 0). */
export const INTERP_BRIDGE_MAX_SPEED = 0.22

/** No lead-in ghosts before the car is actually detected. */
export const LEAD_IN_SEC = 0

/** No coast after last sample — vehicle gone ⇒ overlay gone. */
export const EXTRAPOLATE_SEC = 0

/** Tiny hold only for clock jitter at sample edges — never a coasting stale box. */
export const TRACK_HOLD_AFTER_SEC = 0.05

export type VisibleTrack = {
  track: VisionTrack
  time_s: number
  bbox: { x: number; y: number; w: number; h: number }
  /** Pre-fit detection box — used for duplicate checks so fit inflate doesn't merge neighbors. */
  sourceBbox?: { x: number; y: number; w: number; h: number }
  confidence?: number
  /** Plate TEXT only while the physical plate is likely readable on THIS track. */
  showPlate: boolean
  /**
   * Tax GREEN/RED attached to vehicleTrackId while the vehicle sample is alive.
   * Expires the instant the track sample expires — never a floating global plate.
   */
  showTax: boolean
  /** Plate ROI in current-frame coords (transformed with the vehicle). */
  plateBbox?: { x: number; y: number; w: number; h: number } | null
}

type BBox = { x: number; y: number; w: number; h: number }

type SampledFrame = {
  time_s: number
  bbox: BBox
  bbox_raw?: BBox | null
  confidence?: number
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t
}

function lerpBBox(a: BBox, b: BBox, t: number): BBox {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    w: lerp(a.w, b.w, t),
    h: lerp(a.h, b.h, t),
  }
}

/**
 * Fit the overlay box to the vehicle body. Keep the geometric CENTER stable.
 * Prefer trimming tall YOLO boxes over inventing width into empty pavement.
 */
export function fitVehicleBbox(
  bbox: BBox,
  _raw?: BBox | null,
  vehicleClass?: string | null,
): BBox {
  if (!bbox || typeof bbox.x !== 'number' || typeof bbox.w !== 'number') {
    return { x: 0, y: 0, w: 0.05, h: 0.05 }
  }
  let { x, y, w, h } = bbox
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) {
    return { x: 0, y: 0, w: 0.05, h: 0.05 }
  }
  // YOLO often labels bajaj as truck/bus — keep width tight so boxes don't spill onto empty road
  const isTallClass = vehicleClass === 'bus' || vehicleClass === 'truck'
  const maxAspect = isTallClass ? 1.55 : 1.35
  const absMaxH = isTallClass ? 0.48 : 0.42
  const absMaxW = isTallClass ? 0.32 : 0.28

  // Extreme windshield sliver only — modest widen (never jump to absMaxW)
  if (w > 0.01 && h / w > maxAspect * 1.35) {
    const cx = x + w / 2
    const bottom = y + h
    const targetW = Math.min(absMaxW, Math.max(w * 1.25, h / (maxAspect * 1.2)))
    w = Math.min(absMaxW, targetW)
    h = Math.min(h, w * maxAspect)
    x = cx - w / 2
    // Keep bumper/plate (bottom) when height shrinks
    y = bottom - h
  }

  // Cap runaway width — keep center so the box stays on the car
  if (w > absMaxW) {
    const cx = x + w / 2
    w = absMaxW
    x = cx - w / 2
  }

  const maxH = Math.min(absMaxH, Math.max(0.08, w * maxAspect))
  if (h > maxH) {
    // Keep bumper / plate zone (bottom) — trim canopy ads from the TOP.
    // Keeping the roof made GREEN boxes sit on the upper body with no plate inside.
    const bottom = y + h
    h = maxH
    y = bottom - h
  }
  const bottomCap = 0.92
  if (y + h > bottomCap) {
    h = Math.max(0.08, bottomCap - y)
  }
  if (y < 0) {
    y = 0
  }

  x = Math.max(0, Math.min(1 - w, x))
  y = Math.max(0, Math.min(1 - h, y))
  return { x, y, w: Math.max(0.04, w), h: Math.max(0.06, h) }
}

export function bboxCenterDist(a: BBox, b: BBox) {
  const ax = a.x + a.w / 2
  const ay = a.y + a.h / 2
  const bx = b.x + b.w / 2
  const by = b.y + b.h / 2
  return Math.hypot(ax - bx, ay - by)
}

export function bboxIou(a: BBox, b: BBox) {
  const ax2 = a.x + a.w
  const ay2 = a.y + a.h
  const bx2 = b.x + b.w
  const by2 = b.y + b.h
  const ix1 = Math.max(a.x, b.x)
  const iy1 = Math.max(a.y, b.y)
  const ix2 = Math.min(ax2, bx2)
  const iy2 = Math.min(ay2, by2)
  const iw = Math.max(0, ix2 - ix1)
  const ih = Math.max(0, iy2 - iy1)
  const inter = iw * ih
  const uni = a.w * a.h + b.w * b.h - inter
  return uni > 0 ? inter / uni : 0
}

function trackRank(v: VisibleTrack) {
  // Prefer tax-confirmed / plated tracks, then confidence, then tighter boxes
  const taxBoost = v.showTax ? 1e6 : 0
  const plateBoost = v.showPlate ? 5e5 : 0
  const conf = v.confidence ?? 0
  const area = v.bbox.w * v.bbox.h
  return taxBoost + plateBoost + conf * 100 - area
}

function centerInside(inner: BBox, outer: BBox) {
  const cx = inner.x + inner.w / 2
  const cy = inner.y + inner.h / 2
  return cx >= outer.x && cx <= outer.x + outer.w && cy >= outer.y && cy <= outer.y + outer.h
}

function edgeOverflowRatio(bbox: BBox): number {
  const overflowR = Math.max(0, bbox.x + bbox.w - 1)
  const overflowL = Math.max(0, -bbox.x)
  const overflowT = Math.max(0, -bbox.y)
  const overflowB = Math.max(0, bbox.y + bbox.h - 1)
  return (overflowL + overflowR + overflowT + overflowB) / Math.max(1e-6, bbox.w + bbox.h)
}

/**
 * Plate/tax only: car is leaving / mostly off-frame.
 * Intentionally stricter than vehicle-box visibility — do not use this to hide blue frames.
 */
export function isExitingFrame(bbox: BBox, _evidence?: BBox | null): boolean {
  const cx = bbox.x + bbox.w / 2
  const rightEdge = bbox.x + bbox.w
  // Mostly clipped off the canvas
  if (edgeOverflowRatio(bbox) > 0.35) return true
  // Tiny remnant past the side (plate no longer readable)
  if (cx > 0.95 || cx < 0.05) return true
  if (bbox.x > 0.94 || rightEdge < 0.06) return true
  return false
}

/**
 * Plate/tax gate: reject peeking edge ghosts only.
 * Near-boundary vehicles that are still substantially on-screen remain visible for OCR gates.
 * Vehicle BOXES do not use this to skip rendering (see visibleTracksAtTime).
 */
export function isVehicleClearlyVisible(bbox: BBox): boolean {
  const area = bbox.w * bbox.h
  if (!Number.isFinite(area) || area < 0.012) return false
  if (bbox.w < 0.04 || bbox.h < 0.05) return false
  if (edgeOverflowRatio(bbox) > 0.45) return false
  // Nearly fully outside — not "near the boundary while still in view"
  if (bbox.x + bbox.w < 0.04 || bbox.x > 0.96) return false
  return true
}

function dupBox(v: VisibleTrack): BBox {
  return v.sourceBbox || v.bbox
}

/** Suppress overlapping ghosts — keep one box per physical vehicle. */
export function suppressDuplicateTracks(rows: VisibleTrack[]): VisibleTrack[] {
  const ranked = [...rows].sort((a, b) => trackRank(b) - trackRank(a))
  const kept: VisibleTrack[] = []
  for (const row of ranked) {
    const dup = kept.some((k) => {
      const kb = dupBox(k)
      const rb = dupBox(row)
      const iou = bboxIou(kb, rb)
      // Same body only. Source boxes keep bajaj+SUV (AI-5370) from merging after fit.
      const bothConfirmed = (row.showPlate || row.showTax) && (k.showPlate || k.showTax)
      if (bothConfirmed) {
        return iou >= PLATED_DUP_IOU_THRESH && bboxCenterDist(kb, rb) < 0.1
      }
      if (bboxIou(k.bbox, row.bbox) >= DUPLICATE_IOU_THRESH) return true
      // Blue ghost centered inside a confirmed box = unreal duplicate frame
      if ((k.showPlate || k.showTax) && !(row.showPlate || row.showTax) && centerInside(row.bbox, k.bbox)) {
        return true
      }
      if (
        !(k.showPlate || k.showTax) &&
        !(row.showPlate || row.showTax) &&
        (bboxIou(k.bbox, row.bbox) >= 0.35 || centerInside(row.bbox, k.bbox)) &&
        k.bbox.w * k.bbox.h >= row.bbox.w * row.bbox.h
      ) {
        return true
      }
      return false
    })
    if (!dup) kept.push(row)
  }
  return kept
}

function trackLastTime(track: VisionTrack): number | null {
  const frames = track.frames
  if (!frames?.length) return null
  const last = Number(frames[frames.length - 1]?.time_s)
  return Number.isFinite(last) ? last : null
}

/** Distance from t to the nearest real keyframe — plate/tax require a live sample. */
export function nearestKeyframeDt(track: VisionTrack, t: number): number {
  const frames = track.frames
  if (!frames?.length || !Number.isFinite(t)) return Number.POSITIVE_INFINITY
  let best = Number.POSITIVE_INFINITY
  for (const fr of frames) {
    const ft = Number(fr?.time_s)
    if (!Number.isFinite(ft)) continue
    const dt = Math.abs(ft - t)
    if (dt < best) best = dt
  }
  return best
}

/**
 * Map evidence plate_bbox into the CURRENT vehicle box.
 * Absolute evidence coords must NEVER be drawn — they float on empty pavement
 * after the car moves (the "stale plate" bug).
 * Rejects canopy/ad ROIs (too high on the body) — only lower bumper plate zone.
 */
export function plateBboxForVehicle(
  track: VisionTrack,
  vehicleBbox: BBox,
): BBox | null {
  const ev = track.plate_evidence
  const plate = ev?.plate_bbox
  const evVeh = ev?.bbox
  if (!plate || !evVeh || !(evVeh.w > 1e-6) || !(evVeh.h > 1e-6)) return null
  if (!(plate.w > 0) || !(plate.h > 0)) return null
  const relX = (plate.x - evVeh.x) / evVeh.w
  const relY = (plate.y - evVeh.y) / evVeh.h
  const relW = plate.w / evVeh.w
  const relH = plate.h / evVeh.h
  // Reject nonsense / canopy ads (plates sit mid-low on the vehicle body)
  if (relW <= 0 || relH <= 0 || relW > 0.95 || relH > 0.45) return null
  if (relY < 0.35) return null
  if (relX < -0.15 || relY < -0.05 || relX + relW > 1.15 || relY + relH > 1.2) return null
  const out = {
    x: vehicleBbox.x + relX * vehicleBbox.w,
    y: vehicleBbox.y + relY * vehicleBbox.h,
    w: relW * vehicleBbox.w,
    h: relH * vehicleBbox.h,
  }
  out.x = Math.max(0, Math.min(1 - out.w, out.x))
  out.y = Math.max(0, Math.min(1 - out.h, out.y))
  return out
}

type OcrIdentityOpts = {
  maxAreaRatio: number
  minAreaRatio: number
  maxDistBase: number
  maxDistPerSec: number
  maxDistCap: number
  minIouEscape: number
  /** When set, plate text must stay inside this post-OCR window. */
  maxFollowSec?: number
}

/** Shared OCR proof + identity gate for plate text and tax color. */
function ocrIdentityOk(
  track: VisionTrack,
  t: number,
  bbox: { x: number; y: number; w: number; h: number },
  opts: OcrIdentityOpts,
): boolean {
  if (!track.plate) return false
  if (!isVehicleClearlyVisible(bbox)) return false
  if (isExitingFrame(bbox, null)) return false

  // No plate/tax on interpolated empty-road ghosts — require a live keyframe
  if (nearestKeyframeDt(track, t) > PLATE_KEYFRAME_MAX_SEC) return false

  const ev = track.plate_evidence
  // No OCR proof → never invent a plate / tax color
  if (!ev || typeof ev.time_s !== 'number') return false

  const dt = t - ev.time_s
  // NEVER paint GREEN/plate before OCR saw the plate (no early "frame before plate")
  if (dt < -PLATE_EVIDENCE_TIME_SEC) return false
  if (opts.maxFollowSec != null && dt > opts.maxFollowSec) return false

  const lastT = trackLastTime(track)
  // Track expired ⇒ plate + tax expire together (no independent label life)
  if (lastT != null && t > lastT + TRACK_HOLD_AFTER_SEC) return false

  const area = bbox.w * bbox.h
  const evBox = ev.bbox ? fitVehicleBbox(ev.bbox, null, track.class) : null
  if (evBox) {
    const evArea = Math.max(1e-6, evBox.w * evBox.h)
    const areaRatio = area / evArea
    // Must stay on the same plate-car; reject wall/ghost / ID-switch area jumps
    if (areaRatio > opts.maxAreaRatio || areaRatio < opts.minAreaRatio) return false
    const dist = bboxCenterDist(bbox, evBox)
    const maxDist = Math.min(opts.maxDistCap, opts.maxDistBase + Math.max(0, dt) * opts.maxDistPerSec)
    if (dist > maxDist && bboxIou(bbox, evBox) < opts.minIouEscape) return false
  }
  return true
}

/**
 * Trace PLATE TEXT view:
 *  - VIEW only while the plate is likely readable (near OCR + large enough)
 *  - HIDDEN when plate face / vehicle leaves — never a floating label
 */
export function plateBelongsAtTime(
  track: VisionTrack,
  t: number,
  bbox: { x: number; y: number; w: number; h: number },
): boolean {
  const area = bbox.w * bbox.h
  if (area < PLATE_MIN_AREA) return false

  return ocrIdentityOk(track, t, bbox, {
    maxAreaRatio: 2.5,
    minAreaRatio: 0.4,
    maxDistBase: 0.1,
    maxDistPerSec: 0.08,
    maxDistCap: 0.35,
    minIouEscape: 0.25,
    maxFollowSec: PLATE_FOLLOW_MAX_SEC,
  })
}

/**
 * Tax GREEN/RED follows the vehicle track AFTER OCR evidence (Sayidka REPORT.md).
 * Plate TEXT may use a shorter follow window; tax stays while the vehicle sample is alive.
 * Never before OCR evidence; never after track expire / exit.
 */
export function taxBelongsAtTime(
  track: VisionTrack,
  t: number,
  bbox: { x: number; y: number; w: number; h: number },
): boolean {
  // Tax color only for confirmed GREEN/RED from registry lookup (GRAY → stay BLUE)
  if (!track.tax_status) return false
  const status = String(track.tax_status).toUpperCase()
  if (status !== 'GREEN' && status !== 'RED') return false
  const area = bbox.w * bbox.h
  if (area < 0.02) return false
  return ocrIdentityOk(track, t, bbox, {
    maxAreaRatio: 3.0,
    minAreaRatio: 0.25,
    maxDistBase: 0.15,
    maxDistPerSec: 0.12,
    maxDistCap: 0.5,
    minIouEscape: 0.15,
    // no maxFollowSec — tax lifecycle = vehicle sample, not plate-text window
  })
}

/** Same-track motion must stay physically plausible — blocks ID-switch teleports. */
function isCoherentMotion(prev: BBox, next: BBox, gap: number): boolean {
  if (!(gap > 0)) return false
  const dist = bboxCenterDist(prev, next)
  if (dist / gap > INTERP_BRIDGE_MAX_SPEED) return false
  const a0 = Math.max(1e-6, prev.w * prev.h)
  const a1 = Math.max(1e-6, next.w * next.h)
  const ratio = a0 > a1 ? a0 / a1 : a1 / a0
  return ratio <= 3.5
}

function canBridgeGap(prev: BBox, next: BBox, gap: number): boolean {
  if (!(gap > 0) || gap > INTERP_BRIDGE_MAX_SEC) return false
  return isCoherentMotion(prev, next, gap)
}

/** Hold only at a real keyframe edge — never invent a mid-gap box. */
function holdNearKeyframe(
  t: number,
  prev: { time_s: number; bbox: BBox; confidence?: number; bbox_raw?: BBox | null },
  next: { time_s: number; bbox: BBox; confidence?: number; bbox_raw?: BBox | null } | null,
): SampledFrame | null {
  const hold = !next || Math.abs(prev.time_s - t) <= Math.abs(next.time_s - t) ? prev : next
  if (Math.abs(hold.time_s - t) > TRACK_HOLD_AFTER_SEC) return null
  return {
    time_s: t,
    bbox: hold.bbox,
    bbox_raw: hold.bbox_raw ?? null,
    confidence: hold.confidence,
  }
}

function lerpSample(
  t: number,
  prev: { time_s: number; bbox: BBox; confidence?: number; bbox_raw?: BBox | null },
  next: { time_s: number; bbox: BBox; confidence?: number; bbox_raw?: BBox | null },
  gap: number,
): SampledFrame {
  const u = (t - prev.time_s) / gap
  const rawA = prev.bbox_raw ?? null
  const rawB = next.bbox_raw ?? null
  return {
    time_s: t,
    bbox: lerpBBox(prev.bbox, next.bbox, u),
    bbox_raw: rawA && rawB ? lerpBBox(rawA, rawB, u) : rawA || rawB || null,
    confidence: lerp(prev.confidence ?? 0.5, next.confidence ?? 0.5, u),
  }
}

/**
 * CCTV-style sampling: frame only while a real detection exists on THIS track.
 * Never before first observation, never after last (+ tiny clock hold),
 * never across large/incoherent gaps (no empty-road ghosts / ID-switch attach).
 */
export function sampleTrackAtTime(
  track: VisionTrack,
  t: number,
  maxGapSec = INTERP_MAX_GAP_SEC,
): SampledFrame | null {
  const frames = track?.frames
  if (!frames?.length || !Number.isFinite(t)) return null

  const firstT = Number(frames[0]?.time_s)
  const lastT = Number(frames[frames.length - 1]?.time_s)
  if (!Number.isFinite(firstT) || !Number.isFinite(lastT)) return null
  // Hard lifetime — no lead-in, no coast past observed end
  if (t < firstT + LEAD_IN_SEC) return null
  if (t > lastT + TRACK_HOLD_AFTER_SEC + EXTRAPOLATE_SEC) return null

  let lo = 0
  let hi = frames.length - 1
  let idx = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const midT = Number(frames[mid]?.time_s)
    if (Number.isFinite(midT) && midT <= t) {
      idx = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }

  const prev = frames[idx]
  const next = frames[idx + 1]
  if (!prev?.bbox || typeof prev.bbox.w !== 'number') return null

  // Before first detection — car not found yet → no frame
  if (t < prev.time_s) return null

  const prevSample = {
    time_s: prev.time_s,
    bbox: prev.bbox,
    bbox_raw: (prev as { bbox_raw?: BBox }).bbox_raw ?? null,
    confidence: prev.confidence,
  }

  // Past last detection — hard hide (EXPIRED). No coasting stale boxes.
  if (!next) {
    return holdNearKeyframe(t, prevSample, null)
  }

  const gap = next.time_s - prev.time_s
  if (!next.bbox || typeof next.bbox.w !== 'number') {
    return holdNearKeyframe(t, prevSample, null)
  }

  const nextSample = {
    time_s: next.time_s,
    bbox: next.bbox,
    bbox_raw: (next as { bbox_raw?: BBox }).bbox_raw ?? null,
    confidence: next.confidence,
  }

  // Same-track lerp only inside one sample period. Larger holes → hide (no fabricate).
  if (gap > 0 && gap <= maxGapSec) {
    return lerpSample(t, prevSample, nextSample, gap)
  }

  // Optional coherent bridge (disabled when INTERP_BRIDGE_MAX_SEC === 0)
  if (INTERP_BRIDGE_MAX_SEC > 0 && gap > INTERP_MAX_GAP_SEC && canBridgeGap(prev.bbox, next.bbox, gap)) {
    return lerpSample(t, prevSample, nextSample, gap)
  }

  // Missing observation / occlusion / ID-switch hole — no box mid-gap
  return holdNearKeyframe(t, prevSample, nextSample)
}

/**
 * No EMA — CCTV boxes must stick to the car on the current video frame.
 * Kept as identity helper so callers stay stable.
 */
export function smoothDisplayBbox(
  _prev: BBox | undefined,
  target: BBox,
  _alpha?: number,
): BBox {
  return target
}

/**
 * Playback overlays at video.currentTime (tracks.json timeline):
 *  - Blue vehicle frame whenever sampleTrackAtTime returns a valid bbox (OCR-independent)
 *  - Plate TEXT / tax GREEN|RED gated separately (may be off while blue box stays)
 *  - No sample / track gone → nothing (no stale labels)
 */
export function visibleTracksAtTime(file: VisionTracksFile | null | undefined, t: number): VisibleTrack[] {
  if (!file?.tracks?.length) return []
  const out: VisibleTrack[] = []
  try {
    for (const track of file.tracks) {
      if (!track) continue
      // Optional streaming lifecycle tags — ignore for archival tracks.json
      const life = String(track.state || '').toUpperCase()
      if (life === 'EXPIRED' || life === 'LOST') continue
      const sampled = sampleTrackAtTime(track, t)
      if (!sampled?.bbox) continue
      // Prefer raw YOLO box for placement; fall back to smoothed
      const source = sampled.bbox_raw || sampled.bbox
      const fitted = fitVehicleBbox(source, sampled.bbox_raw, track.class)
      // Vehicle box: any real sample — do NOT hide for edge proximity or OCR failure
      if (!(fitted.w > 0.02 && fitted.h > 0.03)) continue
      const showPlate = plateBelongsAtTime(track, t, fitted)
      const showTax = taxBelongsAtTime(track, t, fitted)
      // Plate ROI must move with the vehicle — never absolute evidence coords
      const plateBbox = showPlate ? plateBboxForVehicle(track, fitted) : null
      out.push({
        track,
        time_s: t,
        bbox: fitted,
        sourceBbox: source,
        confidence: sampled.confidence,
        showPlate,
        showTax,
        plateBbox,
      })
    }
    return suppressDuplicateTracks(out)
  } catch {
    return out
  }
}
