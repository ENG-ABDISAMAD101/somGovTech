import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { applyTaxLookupToTracks, collectTrackPlateQueries } from './vision-tax'
import type { VisionTrack } from '@/components/vision-overlay'

describe('vision tax overlay mapping', () => {
  it('collects OCR plate and candidates for lookup', () => {
    const tracks = [
      { track_id: 1, plate: 'A15370', frames: [], ocr_candidates: { A15370: 2, M74937: 1 } },
      { track_id: 2, plate: null, frames: [] },
    ] as unknown as VisionTrack[]
    const q = collectTrackPlateQueries(tracks)
    assert.ok(q.includes('A15370'))
    assert.ok(q.includes('M74937'))
  })

  it('applies RED/GREEN only when lookup found=true', () => {
    const tracks = [
      { track_id: 1, plate: 'A15370', tax_status: null, frames: [] },
      { track_id: 2, plate: 'TMGR801', tax_status: null, frames: [] },
      { track_id: 3, plate: 'M74937', tax_status: null, frames: [] },
    ] as unknown as VisionTrack[]
    const out = applyTaxLookupToTracks(tracks, [
      {
        ocrPlate: 'A15370',
        plate: 'AI5370',
        displayPlate: 'AI-5370',
        found: true,
        taxStatus: 'RED',
        overlayColor: 'RED',
        matchMethod: 'ocr_key',
      },
      {
        ocrPlate: 'M74937',
        plate: 'M7A937',
        displayPlate: 'M7A937',
        found: true,
        taxStatus: 'GREEN',
        overlayColor: 'GREEN',
        matchMethod: 'edit_distance',
      },
      { ocrPlate: 'TMGR801', plate: 'TMGR801', found: false, taxStatus: null, overlayColor: 'BLUE' },
    ])
    assert.equal(out[0]?.tax_status, 'RED')
    assert.equal(out[0]?.plate, 'AI-5370')
    assert.equal(out[1]?.tax_status, null)
    assert.equal(out[2]?.tax_status, 'GREEN')
  })
})
