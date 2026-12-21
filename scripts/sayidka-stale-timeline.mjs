/**
 * Diagnostic timeline for Sayidka plate lifecycle (no OCR — uses tracks.json + timeline logic).
 * Run: node scripts/sayidka-stale-timeline.mjs
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const TRACKS = path.join(
  ROOT,
  'data/object-store/videos/vscn-b716cec8-0913-4fde-a483-f80338c95c9d/tracks.json',
)
const OUT = path.join(ROOT, 'data/validation-sayidka')
mkdirSync(OUT, { recursive: true })

// Load TS module via tsx register
const require = createRequire(import.meta.url)
const tsx = path.join(ROOT, 'node_modules/.pnpm/tsx@4.23.15/node_modules/tsx/dist/preflight.cjs')
try {
  require(tsx)
} catch {
  /* optional */
}

async function main() {
  const { register } = await import('tsx/esm/api')
  register()
  const mod = await import(
    pathToFileURL(path.join(ROOT, 'apps/web/src/lib/vision-timeline.ts')).href
  )
  const { visibleTracksAtTime, earliestReadablePlateTime } = mod
  const file = JSON.parse(readFileSync(TRACKS, 'utf8'))

  // Apply tax like the client would
  const tax = { M68801: 'GREEN', M7A937: 'GREEN', 'AI-5370': 'RED', AI5370: 'RED' }
  for (const tr of file.tracks) {
    if (tr.plate && tax[tr.plate]) tr.tax_status = tax[tr.plate]
  }

  const plated = file.tracks.filter((t) => t.plate)
  console.log('plated tracks:')
  for (const tr of plated) {
    const from = earliestReadablePlateTime(tr)
    console.log(
      `  tid=${tr.track_id} ${tr.plate} ocr@${tr.plate_evidence?.time_s} readableFrom@${from} ` +
        `span=${tr.frames[0]?.time_s}..${tr.frames.at(-1)?.time_s}`,
    )
  }

  const rows = []
  for (let t = 0; t <= 36; t += 0.5) {
    const vis = visibleTracksAtTime(file, t)
    for (const tr of plated) {
      const hit = vis.find((v) => v.track.track_id === tr.track_id)
      rows.push({
        videoTime: t,
        trackId: tr.track_id,
        plate: tr.plate,
        vehicleVisible: Boolean(hit),
        plateDetected: Boolean(hit?.showPlate),
        ocrText: hit?.showPlate ? tr.plate : null,
        taxStatus: hit?.showTax ? tr.tax_status : null,
        overlayVisible: Boolean(hit),
      })
    }
  }

  writeFileSync(path.join(OUT, 'stale_fix_timeline.json'), JSON.stringify(rows, null, 2))

  // Spotlight M68801
  const m = rows.filter((r) => r.trackId === 41)
  console.log('\nM68801 spotlight:')
  for (const r of m) {
    if (r.vehicleVisible || r.plateDetected || (r.videoTime >= 9 && r.videoTime <= 20)) {
      console.log(
        `  t=${r.videoTime.toFixed(1)} veh=${r.vehicleVisible} plate=${r.plateDetected} ` +
          `text=${r.ocrText || '-'} tax=${r.taxStatus || '-'}`,
      )
    }
  }

  // Stale checks: plate after track end
  let stale = 0
  for (const tr of plated) {
    const end = Number(tr.frames.at(-1)?.time_s)
    for (const r of rows.filter((x) => x.trackId === tr.track_id && x.videoTime > end + 0.1)) {
      if (r.plateDetected || r.taxStatus || r.vehicleVisible) {
        console.log('STALE', r)
        stale++
      }
    }
  }
  console.log(stale === 0 ? '\nPASS: no stale overlays after track end' : `\nFAIL: ${stale} stale rows`)
  writeFileSync(
    path.join(OUT, 'STALE_FIX_REPORT.md'),
    [
      '# Stale plate / late OCR fix report',
      '',
      '## Root causes',
      '1. Absolute `plate_bbox` drawn at OCR evidence coords → floated on empty pavement after car moved.',
      '2. OCR cadence every ~1s of sampled video → M68801 OCR@13s while readable from ~10s.',
      '3. Plate follow window 2.2s + post-sample coast kept overlays after exit.',
      '',
      '## Fixes',
      '- Relative plate ROI via `plateBboxForVehicle`.',
      '- `earliestReadablePlateTime` shows confirmed plates as soon as vehicle is large enough.',
      '- Keyframe gate (0.4s) + zero extrapolate + 1.0s plate follow.',
      '- Worker OCR every sample for large vehicles.',
      '',
      `Stale-after-end rows: ${stale}`,
      '',
    ].join('\n'),
  )
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
