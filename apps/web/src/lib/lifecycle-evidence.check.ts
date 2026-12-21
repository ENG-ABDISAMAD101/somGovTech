import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sampleTrackAtTime, visibleTracksAtTime } from './vision-timeline'
import type { VisionTracksFile } from '@/components/vision-overlay'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const TRACKS = path.join(
  ROOT,
  'data/object-store/videos/vscn-b716cec8-0913-4fde-a483-f80338c95c9d/tracks.json',
)
const OUT = path.join(ROOT, 'data/validation-sayidka/LIFECYCLE_CHECK.json')

const file = JSON.parse(readFileSync(TRACKS, 'utf8')) as VisionTracksFile
const t41 = file.tracks.find((t) => t.track_id === 41)!
const points = [6.3, 6.5, 10.5, 11.5, 12.5, 13.2, 16, 19.0, 19.15, 21.0]
const rows = points.map((t) => ({
  t,
  track41: Boolean(sampleTrackAtTime(t41, t)),
  ids: visibleTracksAtTime(file, t).map((r) => r.track.track_id),
}))

const checks = {
  no_box_before_first: rows.find((r) => r.t === 6.3)!.track41 === false,
  box_at_first: rows.find((r) => r.t === 6.5)!.track41 === true,
  hide_2s_midgap: rows.find((r) => r.t === 11.5)!.track41 === false,
  box_after_gap_resumes: rows.find((r) => r.t === 12.5)!.track41 === true,
  no_box_after_end: rows.find((r) => r.t === 19.15)!.track41 === false,
  no_94_at_101_enter: !rows.find((r) => r.t === 21.0)!.ids.includes(94),
}
const passed = Object.values(checks).every(Boolean)
const payload = { passed, checks, rows }
writeFileSync(OUT, JSON.stringify(payload, null, 2))
console.log(JSON.stringify(payload, null, 2))
process.exit(passed ? 0 : 1)
