import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { applyTaxLookupToTracks } from './vision-tax'

describe('applyTaxLookupToTracks', () => {
  it('maps hyphenated OCR plates to normalized tax-lookup results', () => {
    const tracks = [
      { track_id: 1, plate: 'AI-5370', frames: [] },
      { track_id: 2, plate: 'MGD-4821', frames: [] },
      { track_id: 3, plate: 'ZZ-NONE', frames: [] },
      { track_id: 4, plate: null, frames: [] },
    ]
    const results = [
      {
        ocrPlate: 'AI-5370',
        plate: 'AI5370',
        displayPlate: 'AI-5370',
        found: true,
        taxStatus: 'RED',
        vehicleId: 'veh-ai',
      },
      {
        ocrPlate: 'MGD-4821',
        plate: 'MGD4821',
        displayPlate: 'MGD-4821',
        found: true,
        taxStatus: 'GREEN',
        vehicleId: 'veh-mgd4821',
      },
      { ocrPlate: 'ZZ-NONE', plate: 'ZZNONE', found: false, taxStatus: null, vehicleId: null },
    ]
    const out = applyTaxLookupToTracks(tracks as any, results)
    assert.equal(out[0].tax_status, 'RED')
    assert.equal(out[0].plate, 'AI-5370')
    assert.equal(out[1].tax_status, 'GREEN')
    assert.equal(out[2].tax_status, null)
    assert.equal(out[3].tax_status, null)
  })

  it('resolves noisy OCR via ocrPlate key when registry verified', () => {
    const tracks = [{ track_id: 1, plate: 'A15 JZO', frames: [], ocr_candidates: { 'A15 JZO': 1 } }]
    const results = [
      {
        ocrPlate: 'A15 JZO',
        plate: 'AI5370',
        displayPlate: 'AI-5370',
        found: true,
        taxStatus: 'RED',
        vehicleId: 'veh-ai',
        matchMethod: 'edit_distance',
      },
    ]
    const out = applyTaxLookupToTracks(tracks as any, results)
    assert.equal(out[0].tax_status, 'RED')
    assert.equal(out[0].plate, 'AI-5370')
  })

  it('does not apply another plate tax to unrelated OCR', () => {
    const tracks = [{ track_id: 1, plate: 'MR801', frames: [] }]
    const results = [{ ocrPlate: 'MGD-4821', plate: 'MGD4821', found: true, taxStatus: 'GREEN', vehicleId: 'veh-mgd4821' }]
    const out = applyTaxLookupToTracks(tracks as any, results)
    assert.equal(out[0].tax_status, null)
  })
})
