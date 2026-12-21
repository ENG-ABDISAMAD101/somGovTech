import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CvValidationError,
  assertNoGroundTruth,
  checkFrameDimensions,
  decodeBase64Strict,
  effectiveOcrStatus,
  inspectImage,
  jobResultSchema,
  plateReadSchema,
  verifyCvToken,
} from './cv-frames'
import { makePng } from './__fixtures__/png'

const here = path.dirname(fileURLToPath(import.meta.url))
const JPEG = fs.readFileSync(path.join(here, '__fixtures__', 'cv-frame-sample.jpg'))

describe('CV token verification', () => {
  const original = process.env.CV_INGEST_TOKEN
  afterEach(() => {
    process.env.CV_INGEST_TOKEN = original
  })

  it('accepts only the exact configured token', () => {
    process.env.CV_INGEST_TOKEN = 'unit-token-123'
    assert.equal(verifyCvToken('unit-token-123'), true)
    assert.equal(verifyCvToken(' unit-token-123 '), true)
    assert.equal(verifyCvToken('unit-token-124'), false)
    assert.equal(verifyCvToken('unit-token-1234'), false)
    assert.equal(verifyCvToken(''), false)
    assert.equal(verifyCvToken(undefined), false)
  })

  it('refuses everything when no token is configured', () => {
    delete process.env.CV_INGEST_TOKEN
    assert.equal(verifyCvToken(''), false)
    assert.equal(verifyCvToken('anything'), false)
  })
})

describe('image inspection', () => {
  it('reads dimensions from a real JPEG', () => {
    const info = inspectImage(JPEG)
    assert.equal(info.mime, 'image/jpeg')
    assert.ok(info.width > 0 && info.height > 0)
  })

  it('reads dimensions from a real PNG', () => {
    const info = inspectImage(makePng(320, 180))
    assert.deepEqual(info, { mime: 'image/png', width: 320, height: 180 })
  })

  it('rejects unknown bytes', () => {
    assert.throws(() => inspectImage(Buffer.from('not an image at all, just text')), { code: 'IMAGE_TYPE_UNSUPPORTED' })
  })

  it('rejects a truncated JPEG (no EOI marker)', () => {
    assert.throws(() => inspectImage(JPEG.subarray(0, JPEG.length - 50)), { code: 'IMAGE_TRUNCATED' })
  })

  it('rejects a PNG without IEND', () => {
    const png = makePng(64, 64)
    assert.throws(() => inspectImage(png.subarray(0, png.length - 12)), { code: 'IMAGE_TRUNCATED' })
  })

  it('rejects a PNG whose IHDR chunk is damaged', () => {
    const png = makePng(64, 64)
    png.write('XXXX', 12, 'ascii')
    assert.throws(() => inspectImage(png), { code: 'IMAGE_INVALID' })
  })

  it('enforces dimension bounds and declared sizes', () => {
    assert.throws(() => checkFrameDimensions({ mime: 'image/png', width: 32, height: 200 }), { code: 'IMAGE_DIMENSIONS' })
    assert.throws(() => checkFrameDimensions({ mime: 'image/png', width: 8000, height: 200 }), { code: 'IMAGE_DIMENSIONS' })
    assert.throws(() => checkFrameDimensions({ mime: 'image/png', width: 320, height: 180 }, { width: 640 }), {
      code: 'IMAGE_DIMENSIONS',
    })
    assert.doesNotThrow(() => checkFrameDimensions({ mime: 'image/png', width: 320, height: 180 }, { width: 320, height: 180 }))
  })
})

describe('base64 decoding', () => {
  it('accepts canonical base64 and rejects malformed input', () => {
    assert.deepEqual(decodeBase64Strict(Buffer.from('hello').toString('base64')), Buffer.from('hello'))
    assert.throws(() => decodeBase64Strict('abc$'), { code: 'IMAGE_ENCODING' })
    assert.throws(() => decodeBase64Strict('abcde'), { code: 'IMAGE_ENCODING' })
    assert.throws(() => decodeBase64Strict(''), { code: 'IMAGE_ENCODING' })
  })
})

describe('OCR result validation', () => {
  const crop = 'a'.repeat(64)
  const validResult = {
    workerId: 'kaggle-t4-01',
    inputSource: 'rgb-crop' as const,
    detections: [{ class: 'car', confidence: 0.9, bbox: [10, 20, 200, 180] as [number, number, number, number] }],
    plateReads: [{ recognizedPlate: 'MOG-1234', ocrConfidence: 0.92, ocrStatus: 'OK' as const, cropSha256: crop }],
  }

  it('accepts a complete RGB-crop result', () => {
    assert.doesNotThrow(() => jobResultSchema.parse(validResult))
  })

  it('rejects a plate read with no OCR confidence', () => {
    const bad = structuredClone(validResult) as any
    delete bad.plateReads[0].ocrConfidence
    assert.throws(() => jobResultSchema.parse(bad))
  })

  it('rejects a plate read with no crop hash', () => {
    const bad = structuredClone(validResult) as any
    delete bad.plateReads[0].cropSha256
    assert.throws(() => jobResultSchema.parse(bad))
  })

  it('rejects a malformed crop hash', () => {
    assert.throws(() => plateReadSchema.parse({ recognizedPlate: 'MOG-1234', ocrConfidence: 0.9, ocrStatus: 'OK', cropSha256: 'xyz' }))
  })

  it('rejects any input source other than the RGB crop', () => {
    assert.throws(() => jobResultSchema.parse({ ...validResult, inputSource: 'ground-truth' }))
  })

  it('rejects unknown top-level and nested fields', () => {
    assert.throws(() => jobResultSchema.parse({ ...validResult, extra: 1 }))
    const nested = structuredClone(validResult) as any
    nested.plateReads[0].note = 'x'
    assert.throws(() => jobResultSchema.parse(nested))
  })

  it('requires a plate string when OCR reports a read', () => {
    assert.throws(() =>
      plateReadSchema.parse({ ocrConfidence: 0.9, ocrStatus: 'OK', cropSha256: crop }),
    )
    assert.doesNotThrow(() => plateReadSchema.parse({ ocrConfidence: 0.1, ocrStatus: 'UNREADABLE', cropSha256: crop }))
  })

  it('blocks ground-truth shaped fields before parsing', () => {
    assert.throws(() => assertNoGroundTruth({ plateReads: [{ groundTruthPlate: 'MOG-1234' }] }), {
      code: 'GROUND_TRUTH_REJECTED',
    })
    assert.throws(() => assertNoGroundTruth({ gt_plate: 'MOG-1234' }), { code: 'GROUND_TRUTH_REJECTED' })
    assert.doesNotThrow(() => assertNoGroundTruth(validResult))
  })

  it('downgrades OK reads below the OCR threshold', () => {
    const previous = process.env.OCR_CONFIDENCE_THRESHOLD
    process.env.OCR_CONFIDENCE_THRESHOLD = '0.75'
    try {
      assert.equal(effectiveOcrStatus({ ocrStatus: 'OK', ocrConfidence: 0.5 }), 'LOW_CONFIDENCE')
      assert.equal(effectiveOcrStatus({ ocrStatus: 'OK', ocrConfidence: 0.9 }), 'OK')
      assert.equal(effectiveOcrStatus({ ocrStatus: 'UNREADABLE', ocrConfidence: 0.9 }), 'UNREADABLE')
    } finally {
      process.env.OCR_CONFIDENCE_THRESHOLD = previous
    }
  })

  it('CvValidationError carries a code', () => {
    const err = new CvValidationError('X', 'msg')
    assert.equal(err.code, 'X')
    assert.equal(err.message, 'msg')
  })
})
