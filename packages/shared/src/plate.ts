/** Optional Somali-style pattern (display helper only — create accepts any plate). */
const PLATE = /^[A-Z]{2,4}\d{3,6}[A-Z]{0,2}$/

/** Common EasyOCR / ANPR glyph confusions — used only for verified registry reconciliation. */
const OCR_EQUIV: Record<string, string> = {
  O: '0',
  Q: '0',
  D: '0',
  I: '1',
  L: '1',
  '|': '1',
  Z: '2',
  S: '5',
  B: '8',
  G: '6',
  // CCTV often reads M as Y on Somali bajaj plates
  Y: 'M',
}

/** Symmetric OCR lookalike pairs for soft distance (cost 0). */
const SOFT_PAIRS = new Set([
  'YM',
  'MY',
  '89',
  '98',
  '0O',
  'O0',
  '0Q',
  'Q0',
  '0D',
  'D0',
  '1I',
  'I1',
  '1L',
  'L1',
  '5S',
  'S5',
  '2Z',
  'Z2',
  '8B',
  'B8',
  '6G',
  'G6',
])

function softEqual(a: string, b: string): boolean {
  return a === b || SOFT_PAIRS.has(`${a}${b}`)
}

export function normalizePlate(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

/** Collapse OCR lookalikes so AI5370 and A15370 can compare fairly — not a tax assignment. */
export function normalizePlateOcrKey(raw: string): string {
  return normalizePlate(raw)
    .split('')
    .map((ch) => OCR_EQUIV[ch] ?? ch)
    .join('')
}

export function isValidSomaliPlate(raw: string): boolean {
  const normalized = normalizePlate(raw)
  return PLATE.test(normalized)
}

/** Uppercase display form. Applies hyphen pattern when it matches; otherwise returns freeform uppercase. */
export function formatPlate(raw: string): string {
  const upper = raw.trim().toUpperCase()
  const normalized = normalizePlate(raw)
  if (/^[A-Z]\d[A-Z]\d{2,4}$/.test(normalized) || /^[A-Z]{2}\d[A-Z]\d{2,4}$/.test(normalized)) {
    return normalized
  }
  const match = normalized.match(/^([A-Z]{2,4})(\d{3,6})([A-Z]{0,2})$/)
  if (!match) return upper
  return match[3] ? `${match[1]}-${match[2]}${match[3]}` : `${match[1]}-${match[2]}`
}

function levenshtein(a: string, b: string): number {
  const m = a.length
  const n = b.length
  if (!m) return n
  if (!n) return m
  const dp = new Array<number>(n + 1)
  for (let j = 0; j <= n; j++) dp[j] = j
  for (let i = 1; i <= m; i++) {
    let prev = dp[0]
    dp[0] = i
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j]
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost)
      prev = tmp
    }
  }
  return dp[n]
}

/** Levenshtein where known OCR glyph confusions cost 0. */
function softLevenshtein(a: string, b: string): number {
  const m = a.length
  const n = b.length
  if (!m) return n
  if (!n) return m
  const dp = new Array<number>(n + 1)
  for (let j = 0; j <= n; j++) dp[j] = j
  for (let i = 1; i <= m; i++) {
    let prev = dp[0]!
    dp[0] = i
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j]!
      const cost = softEqual(a[i - 1]!, b[j - 1]!) ? 0 : 1
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + cost)
      prev = tmp
    }
  }
  return dp[n]!
}

/** Digit↔digit mismatches that are not known OCR confusions (blocks M7A517→M7A937). */
function hardDigitMismatches(a: string, b: string): number {
  let n = 0
  const lim = Math.min(a.length, b.length)
  for (let i = 0; i < lim; i++) {
    const ca = a[i]!
    const cb = b[i]!
    if (softEqual(ca, cb)) continue
    if (/\d/.test(ca) && /\d/.test(cb)) n += 1
  }
  return n
}

export type OcrRegistryMatch = {
  plate: string
  method: 'exact' | 'ocr_key' | 'substring' | 'edit_distance'
  distance: number
}

/**
 * Resolve a noisy OCR string to a registry plate ONLY when uniquely verified.
 * - Never invents a plate that is not in the registry
 * - Never returns a match when 2+ registry plates are equally close
 * - Max edit distance 1 (after OCR-key fold) and |len diff| ≤ 1
 * - Also recovers ads/junk wraps like TMM68801P → M68801 when unique
 */
export function resolveOcrPlateAgainstRegistry(
  ocrRaw: string,
  registryPlates: Iterable<string>,
): OcrRegistryMatch | null {
  const ocr = normalizePlate(ocrRaw)
  if (ocr.length < 4) return null

  const registry = [
    ...new Set(
      [...registryPlates].map((p) => normalizePlate(p)).filter((p) => p.length >= 4),
    ),
  ]
  if (!registry.length) return null

  if (registry.includes(ocr)) {
    return { plate: ocr, method: 'exact', distance: 0 }
  }

  const ocrKey = normalizePlateOcrKey(ocr)
  const keyHits = registry.filter((p) => normalizePlateOcrKey(p) === ocrKey)
  if (keyHits.length === 1) {
    return { plate: keyHits[0]!, method: 'ocr_key', distance: 0 }
  }

  // Unique registry plate embedded in OCR junk (TMM68801P → M68801)
  const embedded = registry.filter((p) => {
    if (p.length < 5) return false
    const pk = normalizePlateOcrKey(p)
    return ocr.includes(p) || ocrKey.includes(pk)
  })
  if (embedded.length === 1) {
    return { plate: embedded[0]!, method: 'substring', distance: 0 }
  }

  const scored = registry
    .map((plate) => {
      const plateKey = normalizePlateOcrKey(plate)
      const keyDist = Math.min(levenshtein(ocrKey, plateKey), softLevenshtein(ocrKey, plateKey))
      const rawDist = Math.min(levenshtein(ocr, plate), softLevenshtein(ocr, plate))
      const distance = Math.min(keyDist, rawDist)
      const lenDiff = Math.abs(plate.length - ocr.length)
      let samePrefix = 0
      const lim = Math.min(ocrKey.length, plateKey.length)
      while (samePrefix < lim && softEqual(ocrKey[samePrefix]!, plateKey[samePrefix]!)) samePrefix += 1
      const digitHard = Math.min(hardDigitMismatches(ocr, plate), hardDigitMismatches(ocrKey, plateKey))
      return { plate, distance, lenDiff, samePrefix, digitHard }
    })
    .filter((row) => {
      if (row.lenDiff > 1) return false
      // distance 0–1 always ok (M74937≈M7A937, Y7A837≈M7A937)
      if (row.distance <= 1) return true
      // distance 2 only for glyph noise (A15JZO≈AI5370) — never 2 wrong digits (M7A517≉M7A937)
      return (
        row.distance === 2 &&
        row.lenDiff === 0 &&
        row.digitHard === 0 &&
        row.samePrefix >= 2 &&
        ocr.length >= 5
      )
    })
    .sort((a, b) => a.distance - b.distance || a.lenDiff - b.lenDiff || b.samePrefix - a.samePrefix)

  if (!scored.length) return null
  const best = scored[0]!
  const tied = scored.filter((row) => row.distance === best.distance)
  if (tied.length !== 1) return null
  return { plate: best.plate, method: 'edit_distance', distance: best.distance }
}
