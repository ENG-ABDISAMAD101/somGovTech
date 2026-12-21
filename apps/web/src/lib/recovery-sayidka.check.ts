import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { visibleTracksAtTime } from './vision-timeline'
import type { VisionTracksFile } from '@/components/vision-overlay'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const TRACKS = path.join(
  ROOT,
  'data/object-store/videos/vscn-b716cec8-0913-4fde-a483-f80338c95c9d/tracks.json',
)
const OUT = path.join(ROOT, 'data/validation-sayidka/RECOVERY_CHECK.json')

const file = JSON.parse(readFileSync(TRACKS, 'utf8')) as VisionTracksFile
const tax: Record<string, string> = { M68801: 'GREEN', M7A937: 'GREEN', 'AI-5370': 'RED' }
for (const tr of file.tracks) {
  if (tr.plate && tax[tr.plate]) tr.tax_status = tax[tr.plate]
}

function summary(t: number) {
  const rows = visibleTracksAtTime(file, t)
  return {
    t,
    n: rows.length,
    blue: rows.filter((r) => !r.showTax).length,
    green: rows.filter((r) => r.showTax && String(r.track.tax_status).toUpperCase() === 'GREEN')
      .length,
    red: rows.filter((r) => r.showTax && String(r.track.tax_status).toUpperCase() === 'RED').length,
    plates: rows.filter((r) => r.showPlate).map((r) => r.track.plate),
    ids: rows.map((r) => r.track.track_id),
  }
}

const points = [0.5, 8, 9, 10.5, 13.0, 13.2, 16, 20, 23.2, 26, 29]
const rows = points.map(summary)
const checks = {
  boxes_at_8: summary(8).n > 0,
  boxes_at_10_5_before_ocr: summary(10.5).n > 0,
  boxes_at_13: summary(13.0).n > 0,
  green_at_13_2: summary(13.2).green > 0,
  tax_at_16: summary(16).green > 0,
  tax_at_26: summary(26).green > 0 || summary(26).red > 0,
  clear_tax_by_29: summary(29).green === 0 && summary(29).red === 0,
}
const passed = Object.values(checks).every(Boolean)
const payload = { passed, checks, rows, tracksPath: TRACKS }
writeFileSync(OUT, JSON.stringify(payload, null, 2))
console.log(JSON.stringify(payload, null, 2))
process.exit(passed ? 0 : 1)
