import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { requirePermission } from './guard'
import { HttpError, parse } from './http'

const execFileAsync = promisify(execFile)

const scanSchema = z.object({
  sceneId: z.string().min(1),
  query: z.string().trim().min(3).max(300),
  mode: z.enum(['see', 'happens']).default('happens'),
  intervalSec: z.number().min(1).max(60).default(5),
  maxFrames: z.number().int().min(4).max(120).default(60),
})

export const CANDIDATE_NOTE =
  'AI frame check. A candidate moment is not a violation finding. An officer must review it before any action.'

type FrameVerdict = { match: boolean; confidence: number; reason: string }

export type Moment = {
  startSec: number
  endSec: number
  confidence: number
  reason: string
  thumbnail: string
}

/** Pull one JPEG per interval from the video, at most maxFrames. Returns frames in time order. */
async function sampleFrames(video: Buffer, intervalSec: number, maxFrames: number) {
  const dir = await mkdtemp(path.join(tmpdir(), 'somgov-violation-'))
  try {
    const input = path.join(dir, 'source.mp4')
    await writeFile(input, video)
    await execFileAsync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-i',
        input,
        '-vf',
        `fps=1/${intervalSec},scale=640:-1`,
        '-q:v',
        '5',
        '-frames:v',
        String(maxFrames),
        path.join(dir, 'frame-%04d.jpg'),
      ],
      { timeout: 120_000 },
    )
    const names = (await readdir(dir)).filter((name) => name.startsWith('frame-') && name.endsWith('.jpg')).sort()
    const frames = []
    for (const [index, name] of names.entries()) {
      frames.push({ tSec: index * intervalSec, jpeg: await readFile(path.join(dir, name)) })
    }
    return frames
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function judgeFrame(jpeg: Buffer, query: string, mode: 'see' | 'happens'): Promise<FrameVerdict | null> {
  const key = process.env.OPENROUTER_API_KEY
  if (!key) return null
  const model = process.env.OPENROUTER_VISION_MODEL || process.env.OPENROUTER_MODEL || 'openai/gpt-4o-mini'
  const question =
    mode === 'see'
      ? `Is this thing visible in the frame: ${query}`
      : `Does this event happen in the frame: ${query}. A single frame can only show a moment of it, so answer true only when the frame clearly shows it.`
  const response = await fetch(`${process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1'}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      temperature: 0,
      max_tokens: 120,
      messages: [
        {
          role: 'system',
          content:
            'You check one CCTV frame. Reply with JSON only: {"match": true|false, "confidence": 0..1, "reason": "one short sentence"}. Answer false when unsure. Never identify people.',
        },
        {
          role: 'user',
          content: [
            { type: 'text', text: question },
            { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpeg.toString('base64')}` } },
          ],
        },
      ],
    }),
    signal: AbortSignal.timeout(45_000),
  })
  if (!response.ok) return null
  const json = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> }
  const text = json.choices?.[0]?.message?.content ?? ''
  const match = text.match(/\{[\s\S]*\}/)
  if (!match) return null
  try {
    const parsed = JSON.parse(match[0]) as Partial<FrameVerdict>
    return {
      match: parsed.match === true,
      confidence: Math.max(0, Math.min(1, Number(parsed.confidence ?? 0))),
      reason: String(parsed.reason ?? '').slice(0, 200),
    }
  } catch {
    return null
  }
}

/** Group consecutive matching frames into moments. */
function groupMoments(frames: Array<{ tSec: number; jpeg: Buffer }>, verdicts: Array<FrameVerdict | null>, intervalSec: number): Moment[] {
  const moments: Moment[] = []
  let current: { indexes: number[] } | null = null
  const flush = () => {
    if (!current) return
    const hits = current.indexes.map((i) => ({ i, v: verdicts[i] as FrameVerdict }))
    const best = hits.reduce((a, b) => (b.v.confidence > a.v.confidence ? b : a))
    moments.push({
      startSec: frames[current.indexes[0]].tSec,
      endSec: frames[current.indexes[current.indexes.length - 1]].tSec + intervalSec,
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
  return moments
}

export async function registerViolations(app: FastifyInstance) {
  const view = { preHandler: requirePermission('camera:view') }

  app.post('/violations/scan', view, async (req) => {
    const body = parse(scanSchema, req.body) as {
      sceneId: string
      query: string
      mode: 'see' | 'happens'
      intervalSec: number
      maxFrames: number
    }
    if (!process.env.OPENROUTER_API_KEY) {
      throw new HttpError(503, 'The vision model is not configured (OPENROUTER_API_KEY).', 'LLM_UNAVAILABLE')
    }
    const scene = await app.db.collection('visionScenes').findOne({ _id: body.sceneId as any })
    if (!scene) throw new HttpError(404, 'Scene not found', 'NOT_FOUND')
    if (scene.status !== 'READY' || !scene.originalVideoKey) {
      throw new HttpError(409, 'Scene is not ready for scanning', 'NOT_READY')
    }

    const video = await app.storage.get(scene.originalVideoKey)
    const frames = await sampleFrames(video, body.intervalSec, body.maxFrames)
    if (!frames.length) throw new HttpError(422, 'No frames could be read from this video', 'NO_FRAMES')

    const verdicts: Array<FrameVerdict | null> = new Array(frames.length).fill(null)
    const concurrency = 4
    let next = 0
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (next < frames.length) {
          const index = next++
          verdicts[index] = await judgeFrame(frames[index].jpeg, body.query, body.mode).catch(() => null)
        }
      }),
    )
    const answered = verdicts.filter((v) => v !== null).length
    if (answered === 0) throw new HttpError(502, 'The vision model did not answer. Try again.', 'LLM_UPSTREAM')

    const moments = groupMoments(frames, verdicts, body.intervalSec)
    return {
      sceneId: body.sceneId,
      query: body.query,
      mode: body.mode,
      intervalSec: body.intervalSec,
      framesJudged: answered,
      framesSkipped: frames.length - answered,
      moments,
      establishesViolation: false,
      source: 'recorded' as const,
      note: CANDIDATE_NOTE,
    }
  })
}
