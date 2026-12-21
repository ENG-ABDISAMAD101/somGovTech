import { normalizePlate, taxStatusToOverlayColor } from '@somgov/shared'
import type { VisionTrack } from '@/components/vision-overlay'

export type TaxLookupRow = {
  ocrPlate?: string
  plate: string
  displayPlate?: string
  found?: boolean
  taxStatus: string | null
  overlayColor?: string
  vehicleId?: string | null
  matchMethod?: string | null
}

/** Collect OCR majority plate + alternate OCR candidates for registry lookup. */
export function collectTrackPlateQueries(tracks: VisionTrack[]): string[] {
  const out: string[] = []
  for (const tr of tracks) {
    if (tr.plate) out.push(tr.plate)
    const cands = (tr as VisionTrack & { ocr_candidates?: Record<string, number> }).ocr_candidates
    if (cands) out.push(...Object.keys(cands))
  }
  return [...new Set(out.filter(Boolean))]
}

/** Apply registry tax-lookup rows onto tracks using normalizePlate keys (spaces/hyphens stripped). */
export function applyTaxLookupToTracks(tracks: VisionTrack[], results: TaxLookupRow[]): VisionTrack[] {
  const byOcr = new Map<string, TaxLookupRow>()
  const byPlate = new Map<string, TaxLookupRow>()
  for (const row of results) {
    const ocrKey = normalizePlate(row.ocrPlate || '')
    const plateKey = normalizePlate(row.plate || '')
    if (ocrKey) byOcr.set(ocrKey, row)
    if (plateKey) byPlate.set(plateKey, row)
  }
  return tracks.map((tr) => {
    if (!tr.plate) return { ...tr, tax_status: null }
    const keys = [
      normalizePlate(tr.plate),
      ...Object.keys((tr as VisionTrack & { ocr_candidates?: Record<string, number> }).ocr_candidates || {}).map(
        (k) => normalizePlate(k),
      ),
    ].filter(Boolean)
    let hit: TaxLookupRow | undefined
    for (const key of keys) {
      const row = byOcr.get(key) || byPlate.get(key)
      if (row?.found) {
        hit = row
        break
      }
      if (!hit && row) hit = row
    }
    if (!hit?.found) return { ...tr, tax_status: hit?.taxStatus ?? null, plate_evidence: tr.plate_evidence }
    return {
      ...tr,
      plate: hit.displayPlate || hit.plate || tr.plate,
      tax_status: hit.taxStatus ?? null,
      plate_evidence: tr.plate_evidence,
    }
  })
}

export function overlayColorForTrackTax(taxStatus: string | null | undefined) {
  return taxStatusToOverlayColor(taxStatus)
}
