import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { audit } from './audit'
import { requirePermission } from './guard'
import { HttpError, parse } from './http'
import { parseBytesRange } from './storage'
import { authorizeMediaView } from './routes/vision'

const execFileAsync = promisify(execFile)

/**
 * Case footage is its own store, separate from traffic scenes: cases/<id>/original.mp4 plus meta.json.
 * Only keys in this shape can be listed, played or scanned, so no other storage object is readable.
 */
const CASE_VIDEO_KEY = /^cases\/[A-Za-z0-9-]+\/original\.mp4$/
const isCaseVideoKey = (key: string) => CASE_VIDEO_KEY.test(key)
/** Playback copies are small 360p files made at upload. Scans always read the original. */
const CASE_MEDIA_KEY = /^cases\/([A-Za-z0-9-]+)\/(original|preview)\.mp4$/

/**
 * Make a small 360p playback copy. Returns null when ffmpeg cannot make one, so the upload still
 * succeeds and the page falls back to the original file.
 */
async function makePreview(original: Buffer): Promise<Buffer | null> {
  const dir = await mkdtemp(path.join(tmpdir(), 'somgov-preview-'))
  try {
    const input = path.join(dir, 'source.mp4')
    const output = path.join(dir, 'preview.mp4')
    await writeFile(input, original)
    await execFileAsync(
      'ffmpeg',
      [
        '-v', 'error', '-y', '-i', input,
        '-map', '0:v:0', '-map', '0:a?',
        '-vf', 'scale=trunc(iw*360/ih/2)*2:360',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '32', '-maxrate', '450k', '-bufsize', '900k', '-g', '60',
        '-c:a', 'aac', '-strict', '-2', '-b:a', '64k',
        '-movflags', '+faststart',
        output,
      ],
      { timeout: 300_000 },
    )
    return await readFile(output)
  } catch (err) {
    console.warn(`[violations] playback copy not made: ${err instanceof Error ? err.message : String(err)}`)
    return null
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** How many ranked moments the scan returns. The full per-frame timeline is always returned. */
const TOP_MOMENTS = 10
/** Parallel model calls. Raise with VIOLATION_CONCURRENCY when the provider allows it. */
const CONCURRENCY = Math.max(1, Math.min(32, Number(process.env.VIOLATION_CONCURRENCY) || 12))

/**
 * Government case types. Each one only sets the context the model reads alongside the question;
 * the same candidate-only rules apply to every type.
 */
export const CASE_CATEGORIES = [
  { id: 'general', label: 'General', examples: ['a person climbing over a fence', 'an unattended bag in a queue'] },
  { id: 'public-order', label: 'Public order', examples: ['a crowd blocking a road', 'a fight between people', 'a vehicle driving the wrong way'] },
  { id: 'property', label: 'Property & premises', examples: ['a person forcing a door', 'someone taking an item from a desk', 'damage to a gate or wall'] },
  { id: 'court', label: 'Court & hearings', examples: ['a person standing up and shouting in a room', 'someone throwing an object across a desk'] },
  { id: 'checkpoint', label: 'Checkpoints & counters', examples: ['people crossing a barrier', 'a person pushing ahead in a queue'] },
  { id: 'personal-safety', label: 'Personal safety', examples: ['a person being pushed to the ground', 'someone holding a weapon'] },
] as const

const CATEGORY_IDS = CASE_CATEGORIES.map((c) => c.id) as [string, ...string[]]
const categoryLabel = (id: string) => CASE_CATEGORIES.find((c) => c.id === id)?.label ?? 'General'

const scanSchema = z.object({
  videoKey: z.string().refine(isCaseVideoKey, { message: 'Unknown case footage' }),
  query: z.string().trim().min(3).max(300),
  category: z.enum(CATEGORY_IDS).default('general'),
  mode: z.enum(['see', 'happens']).default('happens'),
  /** Omit to let the scan pick an interval that covers the whole video within maxFrames. */
  intervalSec: z.number().min(1).max(60).optional(),
  maxFrames: z.number().int().min(4).max(300).default(120),
})

export const CANDIDATE_NOTE =
  'AI frame check. A candidate moment is not a violation finding. An officer must review it before any action.'

type FrameVerdict = { match: boolean; confidence: number; reason: string }

export type Moment = {
  rank: number
  startSec: number
  endSec: number
  confidence: number
  reason: string
  thumbnail: string
  /** Frames inside the moment, for the film strip: each with its own score. */
  strip?: Array<{ tSec: number; confidence: number; thumbnail: string | null }>
}

/** Duration in seconds, read from ffmpeg's banner (ffmpeg exits non-zero when given no output). */
async function probeDuration(input: string): Promise<number> {
  try {
    await execFileAsync('ffmpeg', ['-i', input], { timeout: 30_000 })
  } catch (err) {
    const stderr = String((err as { stderr?: string }).stderr ?? '')
    const m = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
    if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
  }
  return 0
}

/**
 * Pull one JPEG per interval across the whole video. When intervalSec is not given, the interval is
 * chosen so the video is covered in at most maxFrames samples.
 */
async function sampleFrames(video: Buffer, intervalArg: number | undefined, maxFrames: number) {
  const dir = await mkdtemp(path.join(tmpdir(), 'somgov-violation-'))
  try {
    const input = path.join(dir, 'source.mp4')
    await writeFile(input, video)
    const durationSec = await probeDuration(input)
    const intervalSec = intervalArg ?? Math.max(1, Math.ceil((durationSec || maxFrames) / maxFrames))
    await execFileAsync(
      'ffmpeg',
      ['-v', 'error', '-i', input, '-vf', `fps=1/${intervalSec},scale=640:-1`, '-q:v', '5', '-frames:v', String(maxFrames), path.join(dir, 'frame-%04d.jpg')],
      { timeout: 300_000 },
    )
    // Small copies for the film strip. Same sampling, so frame N matches thumb N.
    await execFileAsync(
      'ffmpeg',
      ['-v', 'error', '-i', input, '-vf', `fps=1/${intervalSec},scale=200:-1`, '-q:v', '7', '-frames:v', String(maxFrames), path.join(dir, 'thumb-%04d.jpg')],
      { timeout: 300_000 },
    )
    const names = (await readdir(dir)).filter((name) => name.startsWith('frame-') && name.endsWith('.jpg')).sort()
    const frames = []
    for (const [index, name] of names.entries()) {
      const thumb = path.join(dir, `thumb-${name.slice(6, 10)}.jpg`)
      frames.push({
        tSec: index * intervalSec,
        jpeg: await readFile(path.join(dir, name)),
        thumb: await readFile(thumb).catch(() => null),
      })
    }
    return { frames, intervalSec, durationSec }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Frames per model call for "see" mode. One call answers for the whole batch, so fewer round trips. */
const SEE_BATCH = Math.max(1, Math.min(16, Number(process.env.VIOLATION_SEE_BATCH) || 8))
/** "happens" mode looks at windows of consecutive frames, starting every HAPPENS_STEP frames. */
const HAPPENS_WINDOW = 6
const HAPPENS_STEP = 3

const SYSTEM_PROMPT =
  'You review CCTV footage for a government case file. Reply with JSON only. Describe only what is visible. Answer false when unsure. Never identify or name anyone, never guess who a person is, and never decide guilt or whether an offence occurred: a match is only a candidate for an officer to review.'

/** Last provider failure in this process, so a failed scan can say why. Set by askVision. */
let providerFailure = ''

/** One model call with images. Returns the parsed JSON object, or null when the model did not answer usefully. */
async function askVision(jpegs: Buffer[], question: string): Promise<Record<string, unknown> | null> {
  const key = process.env.OPENROUTER_API_KEY
  if (!key) return null
  const model = process.env.OPENROUTER_VISION_MODEL || process.env.OPENROUTER_MODEL || 'openai/gpt-4o-mini'
  const response = await fetch(`${process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1'}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      temperature: 0,
      max_tokens: 200 + jpegs.length * 80,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            { type: 'text', text: question },
            ...jpegs.map((jpeg) => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpeg.toString('base64')}` } })),
          ],
        },
      ],
    }),
    signal: AbortSignal.timeout(60_000),
  })
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 300)
    console.warn(`[violations] vision call failed: HTTP ${response.status} ${detail}`)
    providerFailure = response.status === 402 ? 'The vision provider account has no credits left. Add credits in OpenRouter, then scan again.' : `The vision provider returned HTTP ${response.status}.`
    return null
  }
  const json = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> }
  const text = json.choices?.[0]?.message?.content ?? ''
  const found = text.match(/\{[\s\S]*\}/)
  if (!found) {
    console.warn(`[violations] vision reply had no JSON: ${text.slice(0, 200)}`)
    return null
  }
  try {
    return JSON.parse(found[0]) as Record<string, unknown>
  } catch {
    console.warn(`[violations] vision reply was not valid JSON: ${found[0].slice(0, 200)}`)
    return null
  }
}

const clamp01 = (value: unknown) => Math.max(0, Math.min(1, Number(value ?? 0)))

/** "see": judge a batch of frames in one call. Returns one verdict per frame (null when missing). */
async function judgeSeeBatch(jpegs: Buffer[], query: string, caseType: string): Promise<Array<FrameVerdict | null>> {
  const question =
    `Case type: ${caseType}. These ${jpegs.length} CCTV frames are labelled Frame 1 to Frame ${jpegs.length}, in order. ` +
    `For each frame, say whether this is visible: ${query}. ` +
    `Reply as {"frames":[{"n":1,"match":true|false,"confidence":0..1,"reason":"one short sentence"}]} with one entry per frame.`
  const parsed = await askVision(jpegs, question)
  const list = Array.isArray(parsed?.frames) ? (parsed?.frames as Array<Record<string, unknown>>) : []
  return jpegs.map((_, i) => {
    const entry = list.find((item) => Number(item.n) === i + 1)
    if (!entry) return null
    return { match: entry.match === true, confidence: clamp01(entry.confidence), reason: String(entry.reason ?? '').slice(0, 200) }
  })
}

/** "happens": an action needs motion, so judge a run of consecutive frames together. */
async function judgeHappensWindow(jpegs: Buffer[], query: string, caseType: string): Promise<FrameVerdict | null> {
  const question =
    `Case type: ${caseType}. These ${jpegs.length} frames are consecutive CCTV frames, about one second apart, from one short clip. ` +
    `Does this happen across them: ${query}? Answer true only when the sequence clearly shows it. ` +
    `Reply as {"match": true|false, "confidence": 0..1, "reason": "one short sentence"}.`
  const parsed = await askVision(jpegs, question)
  if (!parsed) return null
  return { match: parsed.match === true, confidence: clamp01(parsed.confidence), reason: String(parsed.reason ?? '').slice(0, 200) }
}

/** Group consecutive matching frames into moments, ranked by confidence. */
function groupMoments(
  frames: Array<{ tSec: number; jpeg: Buffer }>,
  verdicts: Array<FrameVerdict | null>,
  intervalSec: number,
  durationSec: number,
): Omit<Moment, 'rank'>[] {
  const moments: Omit<Moment, 'rank'>[] = []
  let current: { indexes: number[] } | null = null
  const flush = () => {
    if (!current) return
    const hits = current.indexes.map((i) => ({ i, v: verdicts[i] as FrameVerdict }))
    const best = hits.reduce((a, b) => (b.v.confidence > a.v.confidence ? b : a))
    const last = frames[current.indexes[current.indexes.length - 1]].tSec + intervalSec
    moments.push({
      startSec: frames[current.indexes[0]].tSec,
      endSec: durationSec > 0 ? Math.min(last, durationSec) : last,
      confidence: best.v.confidence,
      reason: best.v.reason,
      thumbnail: frames[best.i].jpeg.toString('base64'),
    })
    current = null
  }
  verdicts.forEach((verdict, index) => {
    if (verdict?.match) {
      if (current) current.indexes.push(index)
      else current = { indexes: [index] }
    } else {
      flush()
    }
  })
  flush()
  return moments.sort((a, b) => b.confidence - a.confidence)
}

type CaseMeta = { name: string; fileName: string; sizeBytes: number; uploadedAt: string }

export async function registerViolations(app: FastifyInstance) {
  const view = { preHandler: requirePermission('camera:view') }
  const manage = { preHandler: requirePermission('camera:manage') }

  /** Case footage uploaded for violation review. Traffic scenes are not listed here. */
  app.get('/violations/footage', view, async () => {
    const stored = await app.storage.list('cases/')
    const previews = new Set(
      stored.map((o) => o.key).filter((k) => /^cases\/[A-Za-z0-9-]+\/preview\.mp4$/.test(k)).map((k) => k.split('/')[1]),
    )
    const clips: Array<{ key: string; previewKey: string | null; name: string; sizeBytes: number; uploadedAt: string | null }> = []
    for (const object of stored) {
      if (!isCaseVideoKey(object.key)) continue
      const id = object.key.split('/')[1]
      const metaKey = object.key.replace(/original\.mp4$/, 'meta.json')
      const meta = await app.storage
        .get(metaKey)
        .then((buf) => JSON.parse(buf.toString('utf8')) as CaseMeta)
        .catch(() => null)
      clips.push({
        key: object.key,
        previewKey: previews.has(id) ? `cases/${id}/preview.mp4` : null,
        name: meta?.name || `Case ${id.slice(0, 8)}`,
        sizeBytes: object.size,
        uploadedAt: meta?.uploadedAt ?? null,
      })
    }
    clips.sort((a, b) => (b.uploadedAt ?? '').localeCompare(a.uploadedAt ?? ''))
    return { clips }
  })

  /** Upload case footage. Stored unchanged; no analysis starts until an officer runs a scan. */
  app.post('/violations/cases', manage, async (req) => {
    let name = ''
    let file: { buffer: Buffer; filename: string; mimetype: string } | null = null
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        const buffer = await part.toBuffer()
        if (part.fieldname === 'file') file = { buffer, filename: part.filename, mimetype: part.mimetype }
      } else if (part.fieldname === 'name') {
        name = String(part.value ?? '').trim().slice(0, 120)
      }
    }
    if (!file || !file.buffer.length) throw new HttpError(400, 'Choose a video file', 'BAD_REQUEST')
    if (!/^video\//.test(file.mimetype) && !/\.(mp4|mov|m4v)$/i.test(file.filename)) {
      throw new HttpError(415, 'Upload an MP4 or MOV video', 'UNSUPPORTED_TYPE')
    }
    const id = randomUUID()
    const key = `cases/${id}/original.mp4`
    const meta: CaseMeta = {
      name: name || file.filename,
      fileName: file.filename,
      sizeBytes: file.buffer.length,
      uploadedAt: new Date().toISOString(),
    }
    // Both writes are independent; running them together halves the wait on remote storage.
    await Promise.all([
      app.storage.put(key, file.buffer, 'video/mp4'),
      app.storage.put(`cases/${id}/meta.json`, Buffer.from(JSON.stringify(meta)), 'application/json'),
    ])
    // Small playback copy for the page. The original above stays untouched for scans.
    const preview = await makePreview(file.buffer)
    const previewKey = preview ? `cases/${id}/preview.mp4` : null
    if (preview) await app.storage.put(previewKey as string, preview, 'video/mp4')
    await audit(req, { action: 'violation.case.upload', resource: 'footage', resourceId: key, meta: { name: meta.name, sizeBytes: meta.sizeBytes, previewBytes: preview?.length ?? 0 } })
    return { key, previewKey, caseId: id, ...meta }
  })

  /**
   * Make the playback copy for a case uploaded before playback copies existed. The original is only read,
   * never changed. Returns at once when the copy is already there.
   */
  app.post('/violations/cases/:id/preview', manage, async (req) => {
    const id = String((req.params as { id?: string }).id ?? '')
    if (!/^[A-Za-z0-9-]+$/.test(id)) throw new HttpError(400, 'Unknown footage', 'BAD_REQUEST')
    const previewKey = `cases/${id}/preview.mp4`
    if (await app.storage.head(previewKey)) return { previewKey }
    const originalKey = `cases/${id}/original.mp4`
    if (!(await app.storage.head(originalKey))) throw new HttpError(404, 'Footage not found', 'NOT_FOUND')
    const preview = await makePreview(await app.storage.get(originalKey))
    if (!preview) throw new HttpError(422, 'A playback copy could not be made for this footage.', 'PREVIEW_FAILED')
    await app.storage.put(previewKey, preview, 'video/mp4')
    await audit(req, { action: 'violation.case.preview', resource: 'footage', resourceId: originalKey, meta: { previewBytes: preview.length } })
    return { previewKey }
  })

  /** Case types and their example questions, so the page and the API share one list. */
  app.get('/violations/categories', view, async () => ({ categories: CASE_CATEGORIES }))

  /** Streams a case clip for the page's <video> element (Range supported). */
  app.get('/violations/footage/media', async (req, reply) => {
    await authorizeMediaView(app, req, reply)
    if (reply.sent) return
    const key = String((req.query as { key?: string }).key ?? '')
    if (!CASE_MEDIA_KEY.test(key)) throw new HttpError(400, 'Unknown footage', 'BAD_REQUEST')
    // Remote storage: hand the player a short-lived signed URL, so ranges go straight to storage
    // instead of through this API (each API range cost two storage round trips and stalled playback).
    const signed = await app.storage.signedGetUrl(key, 3600)
    if (signed) return reply.redirect(signed, 302)
    const head = await app.storage.head(key)
    if (!head) throw new HttpError(404, 'Footage not found', 'NOT_FOUND')
    const range = parseBytesRange(req.headers.range, head.size)
    reply.header('Content-Type', 'video/mp4')
    reply.header('Accept-Ranges', 'bytes')
    const out = await app.storage.openRange(key, range)
    reply.code(out.partial ? 206 : 200)
    reply.header('Content-Length', String(out.contentLength))
    if (out.contentRange) reply.header('Content-Range', out.contentRange)
    return reply.send(out.stream)
  })

  app.post('/violations/scan', view, async (req) => {
    const body = parse(scanSchema, req.body) as {
      videoKey: string
      query: string
      category: string
      mode: 'see' | 'happens'
      intervalSec?: number
      maxFrames: number
    }
    if (!process.env.OPENROUTER_API_KEY) {
      throw new HttpError(503, 'The vision model is not configured (OPENROUTER_API_KEY).', 'LLM_UNAVAILABLE')
    }
    const head = await app.storage.head(body.videoKey)
    if (!head) throw new HttpError(404, 'Footage not found', 'NOT_FOUND')

    const video = await app.storage.get(body.videoKey)
    const { frames, intervalSec, durationSec } = await sampleFrames(video, body.intervalSec, body.maxFrames)
    if (!frames.length) throw new HttpError(422, 'No frames could be read from this video', 'NO_FRAMES')

    // Jobs: "see" takes batches of frames; "happens" takes windows that start every HAPPENS_STEP frames.
    // A window's verdict covers its own block of HAPPENS_STEP frames, so each frame gets exactly one verdict.
    const caseLabel = categoryLabel(body.category)
    providerFailure = ''
    const verdicts: Array<FrameVerdict | null> = new Array(frames.length).fill(null)
    const jobs: Array<() => Promise<void>> = []
    if (body.mode === 'see') {
      for (let start = 0; start < frames.length; start += SEE_BATCH) {
        const indexes = Array.from({ length: Math.min(SEE_BATCH, frames.length - start) }, (_, k) => start + k)
        jobs.push(async () => {
          const results = await judgeSeeBatch(indexes.map((i) => frames[i].jpeg), body.query, caseLabel).catch((err: unknown) => {
            console.warn(`[violations] see batch failed: ${err instanceof Error ? err.message : String(err)}`)
            return null
          })
          indexes.forEach((frameIndex, k) => {
            verdicts[frameIndex] = results?.[k] ?? null
          })
        })
      }
    } else {
      for (let start = 0; start < frames.length; start += HAPPENS_STEP) {
        const window = frames.slice(start, start + HAPPENS_WINDOW)
        if (window.length < 2) continue
        jobs.push(async () => {
          const verdict = await judgeHappensWindow(window.map((f) => f.jpeg), body.query, caseLabel).catch((err: unknown) => {
            console.warn(`[violations] happens window failed: ${err instanceof Error ? err.message : String(err)}`)
            return null
          })
          for (let k = start; k < Math.min(start + HAPPENS_STEP, frames.length); k++) verdicts[k] = verdict
        })
      }
    }
    let nextJob = 0
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, async () => {
        while (nextJob < jobs.length) {
          await jobs[nextJob++]()
        }
      }),
    )
    const answered = verdicts.filter((v) => v !== null).length
    if (answered === 0) {
      throw new HttpError(502, providerFailure || 'The vision model did not answer. Try again.', 'LLM_UPSTREAM')
    }

    const timeline = frames.map((frame, index) => ({
      tSec: frame.tSec,
      confidence: verdicts[index]?.confidence ?? 0,
      match: verdicts[index]?.match === true,
    }))
    const moments: Moment[] = groupMoments(frames, verdicts, intervalSec, durationSec)
      .slice(0, TOP_MOMENTS)
      .map((moment, index) => ({
        rank: index + 1,
        ...moment,
        strip: frames
          .map((frame, i) => ({
            tSec: frame.tSec,
            confidence: verdicts[i]?.confidence ?? 0,
            thumbnail: frame.thumb ? frame.thumb.toString('base64') : null,
          }))
          .filter((f) => f.tSec >= moment.startSec && f.tSec < moment.endSec),
      }))
    await audit(req, {
      action: 'violation.scan',
      resource: 'footage',
      resourceId: body.videoKey,
      meta: { query: body.query, category: body.category, mode: body.mode, framesJudged: answered, candidates: moments.length },
    })
    return {
      videoKey: body.videoKey,
      query: body.query,
      category: body.category,
      mode: body.mode,
      durationSec: Math.round(durationSec * 10) / 10,
      intervalSec,
      framesJudged: answered,
      framesSkipped: frames.length - answered,
      timeline,
      moments,
      establishesViolation: false,
      source: 'recorded' as const,
      note: CANDIDATE_NOTE,
    }
  })
}
