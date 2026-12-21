/**
 * In-browser plate finding and frame-to-frame tracking for the live camera.
 *
 * This only answers "where is something that looks like a plate, and where did it move".
 * It never reads characters; the text comes from the CV service.
 */

export type Box = { x: number; y: number; w: number; h: number }

export type Gray = { data: Uint8Array; w: number; h: number }

export function toGray(rgba: Uint8ClampedArray, w: number, h: number): Gray {
  const data = new Uint8Array(w * h)
  for (let i = 0, j = 0; i < data.length; i++, j += 4) {
    data[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8
  }
  return { data, w, h }
}

function halve(g: Gray): Gray {
  const w = g.w >> 1
  const h = g.h >> 1
  const data = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * 2 * g.w + x * 2
      data[y * w + x] = (g.data[i] + g.data[i + 1] + g.data[i + g.w] + g.data[i + g.w + 1]) >> 2
    }
  }
  return { data, w, h }
}

export function iou(a: Box, b: Box) {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
  const inter = ix * iy
  return inter ? inter / (a.w * a.h + b.w * b.h - inter) : 0
}

type Candidate = Box & { score: number }

/** Plates are wide blocks packed with vertical strokes on a high-contrast ground. */
function locateAtScale(g: Gray): Candidate[] {
  const { data, w, h } = g
  const mask = new Uint8Array(w * h)
  const GAP = 13
  const MIN_RUN = 10
  for (let y = 1; y < h - 1; y++) {
    const row = y * w
    let last = -GAP - 1
    for (let x = 1; x < w - 1; x++) {
      if (Math.abs(data[row + x + 1] - data[row + x - 1]) < 60) continue
      if (x - last <= GAP) mask.fill(1, row + last, row + x + 1)
      else mask[row + x] = 1
      last = x
    }
    let start = -1
    for (let x = 0; x <= w; x++) {
      const on = x < w && mask[row + x] === 1
      if (on && start < 0) start = x
      else if (!on && start >= 0) {
        if (x - start < MIN_RUN) mask.fill(0, row + start, row + x)
        start = -1
      }
    }
  }

  const out: Candidate[] = []
  const stack: number[] = []
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] !== 1) continue
    let minX = w
    let maxX = 0
    let minY = h
    let maxY = 0
    let count = 0
    mask[i] = 2
    stack.push(i)
    while (stack.length) {
      const p = stack.pop()!
      const x = p % w
      const y = (p / w) | 0
      count++
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
      for (const n of [p - 1, p + 1, p - w, p + w]) {
        if (n >= 0 && n < mask.length && mask[n] === 1) {
          mask[n] = 2
          stack.push(n)
        }
      }
    }
    const bw = maxX - minX + 1
    const bh = maxY - minY + 1
    const aspect = bw / bh
    const fill = count / (bw * bh)
    if (bw < 28 || bh < 8 || bw > w * 0.85 || bh > h * 0.4) continue
    if (aspect < 1.6 || aspect > 7.5 || fill < 0.45) continue

    let sum = 0
    let sq = 0
    let n = 0
    for (let y = minY; y <= maxY; y += 2) {
      for (let x = minX; x <= maxX; x += 2) {
        const v = data[y * w + x]
        sum += v
        sq += v * v
        n++
      }
    }
    const mean = sum / n
    const spread = Math.sqrt(Math.max(0, sq / n - mean * mean))
    if (spread < 32 || mean < 60) continue
    const centre = 1.2 - Math.abs((minX + maxX) / 2 / w - 0.5)
    out.push({
      x: minX,
      y: minY,
      w: bw,
      h: bh,
      score: fill * spread * Math.min(aspect, 4.5) * Math.sqrt(bw * bh) * centre,
    })
  }
  return out
}

/** Best few plate-shaped regions, in the pixel space of `g`. */
export function locatePlates(g: Gray, max = 4): Box[] {
  const small = halve(g) // catches close-up plates whose characters are far apart
  const all = [
    ...locateAtScale(g),
    ...locateAtScale(small).map((c) => ({ x: c.x * 2, y: c.y * 2, w: c.w * 2, h: c.h * 2, score: c.score * 2 })),
  ].sort((a, b) => b.score - a.score)
  const kept: Box[] = []
  for (const c of all) {
    if (kept.some((k) => iou(k, c) > 0.15)) continue
    const padX = c.w * 0.05
    const padY = c.h * 0.18
    kept.push({
      x: Math.max(0, c.x - padX),
      y: Math.max(0, c.y - padY),
      w: Math.min(g.w - Math.max(0, c.x - padX), c.w + padX * 2),
      h: Math.min(g.h - Math.max(0, c.y - padY), c.h + padY * 2),
    })
    if (kept.length >= max) break
  }
  return kept
}

export type Template = { data: Float32Array; tw: number; th: number }

export function makeTemplate(g: Gray, box: Box): Template {
  const tw = Math.min(48, Math.max(8, Math.round(box.w)))
  const th = Math.max(6, Math.round((tw * box.h) / box.w))
  const data = new Float32Array(tw * th)
  let sum = 0
  for (let y = 0; y < th; y++) {
    const sy = Math.min(g.h - 1, Math.max(0, Math.round(box.y + ((y + 0.5) * box.h) / th)))
    for (let x = 0; x < tw; x++) {
      const sx = Math.min(g.w - 1, Math.max(0, Math.round(box.x + ((x + 0.5) * box.w) / tw)))
      data[y * tw + x] = g.data[sy * g.w + sx]
      sum += data[y * tw + x]
    }
  }
  const mean = sum / data.length
  for (let i = 0; i < data.length; i++) data[i] -= mean
  return { data, tw, th }
}

/** How much light and dark the template has. Near zero means blank background. */
export function texture(t: Template) {
  let sum = 0
  for (let i = 0; i < t.data.length; i++) sum += Math.abs(t.data[i])
  return sum / t.data.length
}

/**
 * Search around `from` for the template; coarse pass first, then refine to the pixel.
 * The result's `diff` is brightness independent, and lower is better.
 */
export function follow(g: Gray, t: Template, from: Box, radius = 32): { box: Box; diff: number } {
  const n = t.data.length
  const offsets = new Int32Array(n)
  for (let y = 0; y < t.th; y++) {
    const sy = Math.round(((y + 0.5) * from.h) / t.th - 0.5)
    for (let x = 0; x < t.tw; x++) offsets[y * t.tw + x] = sy * g.w + Math.round(((x + 0.5) * from.w) / t.tw - 0.5)
  }
  const maxX = Math.max(0, g.w - Math.ceil(from.w))
  const maxY = Math.max(0, g.h - Math.ceil(from.h))
  const values = new Float32Array(n)
  let bestX = Math.min(maxX, Math.max(0, Math.round(from.x)))
  let bestY = Math.min(maxY, Math.max(0, Math.round(from.y)))
  let bestSum = Infinity

  const attempt = (x: number, y: number) => {
    if (x < 0 || y < 0 || x > maxX || y > maxY) return
    const origin = y * g.w + x
    let mean = 0
    for (let i = 0; i < n; i++) mean += values[i] = g.data[origin + offsets[i]]
    mean /= n
    let sum = 0
    // Give up on this position as soon as it cannot beat the best one
    for (let i = 0; i < n && sum < bestSum; i++) sum += Math.abs(t.data[i] - values[i] + mean)
    if (sum < bestSum) {
      bestSum = sum
      bestX = x
      bestY = y
    }
  }
  const search = (cx: number, cy: number, r: number, step: number) => {
    for (let dy = -r; dy <= r; dy += step) {
      for (let dx = -r; dx <= r; dx += step) attempt(cx + dx, cy + dy)
    }
  }
  attempt(bestX, bestY)
  search(bestX, bestY, radius, 4)
  search(bestX, bestY, 3, 1)
  return { box: { x: bestX, y: bestY, w: from.w, h: from.h }, diff: bestSum / n }
}
