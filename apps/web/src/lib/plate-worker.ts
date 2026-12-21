/**
 * Runs the pixel work (follow tracks, find plates) off the main thread, so drawing and the
 * camera preview never wait for it.
 */
import { follow, locatePlates, makeTemplate, texture, toGray, type Box, type Gray, type Template } from './plate-tracker'

export type WorkerTrack = { id: number; box: Box; template: Template }

export type WorkerRequest =
  | { type: 'frame'; source: VideoFrame | ImageBitmap; width: number; height: number; tracks: WorkerTrack[]; locate: boolean; keep: boolean }
  /** Place boxes found in the kept frame into the newest frame. */
  | { type: 'seed'; boxes: Box[] }

export type WorkerResponse =
  | {
      type: 'frame'
      ms: number
      found: Array<{ id: number; box: Box; diff: number; texture: number }>
      candidates: Array<{ box: Box; template: Template }>
    }
  /** Raw pixel access is not available for this camera; send bitmaps instead. */
  | { type: 'unsupported' }
  | { type: 'seed'; seeds: Array<{ box: Box; template: Template; diff: number; texture: number }> }

let canvas: OffscreenCanvas | null = null
let pixels: Uint8Array | null = null

/**
 * Small grayscale copy straight from the camera frame's own memory. Reading it back through a
 * canvas costs about 30 ms per frame on a machine without a graphics card; this costs about 5.
 */
async function grayFromFrame(frame: VideoFrame, width: number, height: number): Promise<Gray> {
  const format = String(frame.format)
  const packed = /^(RGB|BGR)/.test(format)
  if (!packed && format !== 'I420' && format !== 'I420A' && format !== 'NV12') throw new Error(`Unsupported ${format}`)
  const size = frame.allocationSize()
  if (!pixels || pixels.length < size) pixels = new Uint8Array(size)
  const [plane] = await frame.copyTo(pixels)
  const sourceWidth = frame.visibleRect!.width
  const sourceHeight = frame.visibleRect!.height
  const bytes = packed ? 4 : 1
  // In the planar formats the first plane already is brightness; packed ones need the colours mixed
  const at = (i: number) => (packed ? (pixels![i] + 2 * pixels![i + 1] + pixels![i + 2]) >> 2 : pixels![i])
  const data = new Uint8Array(width * height)
  const stepX = sourceWidth / width
  const stepY = sourceHeight / height
  for (let y = 0; y < height; y++) {
    const row = plane.offset + ((y * stepY) | 0) * plane.stride
    const below = plane.offset + ((y * stepY + stepY / 2) | 0) * plane.stride
    for (let x = 0; x < width; x++) {
      const left = ((x * stepX) | 0) * bytes
      const right = ((x * stepX + stepX / 2) | 0) * bytes
      data[y * width + x] = (at(row + left) + at(row + right) + at(below + left) + at(below + right)) >> 2
    }
  }
  return { data, w: width, h: height }
}

function grayFromBitmap(bitmap: ImageBitmap, width: number, height: number): Gray {
  if (!canvas || canvas.width !== width || canvas.height !== height) canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(bitmap, 0, 0, width, height)
  return toGray(ctx.getImageData(0, 0, width, height).data, width, height)
}
let latest: Gray | null = null
let kept: Gray | null = null

self.onmessage = async ({ data }: MessageEvent<WorkerRequest>) => {
  if (data.type === 'seed') {
    const seeds =
      kept && latest
        ? data.boxes.map((box) => {
            const template = makeTemplate(kept!, box)
            const found = follow(latest!, template, box, 160)
            return { box: found.box, template, diff: found.diff, texture: texture(template) }
          })
        : []
    postMessage({ type: 'seed', seeds } satisfies WorkerResponse)
    return
  }

  const started = performance.now()
  const { source, width, height } = data
  let gray: Gray
  try {
    gray = 'copyTo' in source ? await grayFromFrame(source, width, height) : grayFromBitmap(source, width, height)
  } catch {
    postMessage({ type: 'unsupported' } satisfies WorkerResponse)
    return
  } finally {
    source.close()
  }
  latest = gray
  if (data.keep) kept = gray

  const found = data.tracks.map((track) => {
    const result = follow(gray, track.template, track.box)
    return { id: track.id, box: result.box, diff: result.diff, texture: texture(track.template) }
  })
  const candidates = data.locate ? locatePlates(gray).map((box) => ({ box, template: makeTemplate(gray, box) })) : []
  postMessage({ type: 'frame', ms: performance.now() - started, found, candidates } satisfies WorkerResponse)
}
