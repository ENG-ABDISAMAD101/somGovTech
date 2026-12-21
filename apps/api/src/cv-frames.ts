import { createHash, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'

/**
 * Validation for the CARLA/Kaggle frame pipeline. Pure functions only (no database, no storage)
 * so they can be unit-tested directly. Routes live in routes/cv-frames.ts.
 *
 * Image checks are structural (magic bytes, header dimensions, end-of-image markers).
 * They do not fully decode the image, so they reject malformed uploads but do not prove
 * the pixels are a valid picture.
 */

export const CV_FRAME_MAX_BYTES = Number(process.env.CV_FRAME_MAX_BYTES || 4 * 1024 * 1024)
/** JSON body cap for the frame route: base64 adds ~33%, plus metadata. */
export const CV_FRAME_BODY_LIMIT = Math.ceil((CV_FRAME_MAX_BYTES * 4) / 3) + 64 * 1024
export const CV_FRAME_MIN_DIM = 64
export const CV_FRAME_MAX_DIM = 4096
export const CV_JOB_LEASE_MS = 5 * 60_000
export const CV_JOB_MAX_ATTEMPTS = 3
export const CV_WORKER_STALE_MS = 120_000

export class CvValidationError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message)
  }
}

/** Requires an explicit CV_INGEST_TOKEN. No default value is used, unlike the older CARLA routes. */
export function cvTokenConfigured(): boolean {
  return Boolean(process.env.CV_INGEST_TOKEN?.trim())
}

export function verifyCvToken(header: unknown): boolean {
  const expected = process.env.CV_INGEST_TOKEN?.trim() || ''
  const got = typeof header === 'string' ? header.trim() : ''
  if (!expected || !got) return false
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(got, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

export type ImageInfo = { mime: 'image/jpeg' | 'image/png'; width: number; height: number }

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** Reads the image type and header dimensions, and checks the end-of-image marker. */
export function inspectImage(buf: Buffer): ImageInfo {
  if (buf.length >= 33 && buf.subarray(0, 8).equals(PNG_SIG)) {
    if (buf.toString('ascii', 12, 16) !== 'IHDR') {
      throw new CvValidationError('IMAGE_INVALID', 'PNG header is missing IHDR')
    }
    if (!buf.subarray(-12).includes(Buffer.from('IEND'))) {
      throw new CvValidationError('IMAGE_TRUNCATED', 'PNG has no IEND chunk')
    }
    return { mime: 'image/png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
  }

  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    if (buf[buf.length - 2] !== 0xff || buf[buf.length - 1] !== 0xd9) {
      throw new CvValidationError('IMAGE_TRUNCATED', 'JPEG does not end with an EOI marker')
    }
    let i = 2
    while (i + 4 <= buf.length) {
      if (buf[i] !== 0xff) break
      let marker = buf[i + 1]
      i += 2
      // Skip fill bytes (0xFF padding before a marker).
      while (marker === 0xff && i < buf.length) {
        marker = buf[i]
        i += 1
      }
      if (marker === 0xd9) break
      // Standalone markers have no length field.
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
      const segLen = buf.readUInt16BE(i)
      const isStartOfFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
      if (isStartOfFrame) {
        if (i + 7 > buf.length) break
        return { mime: 'image/jpeg', height: buf.readUInt16BE(i + 3), width: buf.readUInt16BE(i + 5) }
      }
      i += segLen
    }
    throw new CvValidationError('IMAGE_INVALID', 'JPEG has no readable frame header')
  }

  throw new CvValidationError('IMAGE_TYPE_UNSUPPORTED', 'Only JPEG or PNG frames are accepted')
}

export function checkFrameDimensions(info: ImageInfo, declared?: { width?: number; height?: number }) {
  for (const [label, value] of [
    ['width', info.width],
    ['height', info.height],
  ] as const) {
    if (value < CV_FRAME_MIN_DIM || value > CV_FRAME_MAX_DIM) {
      throw new CvValidationError('IMAGE_DIMENSIONS', `${label} ${value} is outside ${CV_FRAME_MIN_DIM}-${CV_FRAME_MAX_DIM}`)
    }
  }
  if (declared?.width !== undefined && declared.width !== info.width) {
    throw new CvValidationError('IMAGE_DIMENSIONS', 'declared width does not match the image header')
  }
  if (declared?.height !== undefined && declared.height !== info.height) {
    throw new CvValidationError('IMAGE_DIMENSIONS', 'declared height does not match the image header')
  }
}

/** Decodes base64 strictly: rejects characters outside the alphabet and bad padding. */
export function decodeBase64Strict(value: string): Buffer {
  if (value.length === 0 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new CvValidationError('IMAGE_ENCODING', 'imageBase64 is not valid base64')
  }
  return Buffer.from(value, 'base64')
}

export function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

const ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/
export const safeId = z.string().regex(ID_PATTERN, 'id may use letters, digits, . _ : - only')
export const workerIdSchema = z.string().regex(/^[A-Za-z0-9._-]{1,64}$/, 'workerId may use letters, digits, . _ - only')

const bbox = z.tuple([z.number(), z.number(), z.number(), z.number()])

export const frameUploadSchema = z.object({
  simulationId: safeId,
  cameraId: safeId,
  frameId: safeId,
  capturedAt: z.string().datetime(),
  imageBase64: z.string().min(4).max(CV_FRAME_BODY_LIMIT),
  sha256: z.string().regex(/^[a-f0-9]{64}$/, 'sha256 must be 64 lowercase hex characters'),
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  source: z.string(),
})

export const plateReadSchema = z
  .object({
    recognizedPlate: z.string().regex(/^[A-Z0-9-]{3,16}$/).optional(),
    ocrConfidence: z.number().min(0).max(1),
    ocrStatus: z.enum(['OK', 'LOW_CONFIDENCE', 'UNREADABLE', 'NO_PLATE']),
    cropSha256: z.string().regex(/^[a-f0-9]{64}$/, 'cropSha256 must be 64 lowercase hex characters'),
    bbox: bbox.optional(),
  })
  .strict()
  .superRefine((read, ctx) => {
    if ((read.ocrStatus === 'OK' || read.ocrStatus === 'LOW_CONFIDENCE') && !read.recognizedPlate) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'recognizedPlate is required when ocrStatus is OK or LOW_CONFIDENCE' })
    }
  })

export const jobResultSchema = z
  .object({
    workerId: workerIdSchema,
    inputSource: z.literal('rgb-crop'),
    detections: z
      .array(
        z
          .object({
            class: z.string().min(1).max(32),
            confidence: z.number().min(0).max(1),
            bbox,
          })
          .strict(),
      )
      .max(200)
      .default([]),
    plateReads: z.array(plateReadSchema).max(50).default([]),
    latenciesMs: z.record(z.string(), z.number().min(0)).optional(),
  })
  .strict()

const GROUND_TRUTH_KEY = /(ground|groundtruth|gt_?plate|carlaplate|actorplate|truthplate|gtplate)/i

/** Rejects any key that looks like CARLA ground truth before the result is accepted. */
export function assertNoGroundTruth(value: unknown, path = '$'): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoGroundTruth(item, `${path}[${index}]`))
    return
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (GROUND_TRUTH_KEY.test(key)) {
        throw new CvValidationError('GROUND_TRUTH_REJECTED', `field ${path}.${key} looks like ground truth and is not accepted`)
      }
      assertNoGroundTruth(child, `${path}.${key}`)
    }
  }
}

/** Server-side OCR gate: an OK read below the threshold is stored as LOW_CONFIDENCE. */
export function effectiveOcrStatus(read: { ocrStatus: string; ocrConfidence: number }): string {
  const threshold = Number(process.env.OCR_CONFIDENCE_THRESHOLD || 0.75)
  if (read.ocrStatus === 'OK' && read.ocrConfidence < threshold) return 'LOW_CONFIDENCE'
  return read.ocrStatus
}
