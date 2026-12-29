# Synthetic DEMO plate dataset generator

Status: implemented in `tools/synth-plates/` (P2.4C). The pilot dataset has **not** been generated yet (P2.4D).

## Purpose and safety

The generator produces fictional Somali-style plates and procedural vehicle scenes for plate detection, OCR,
plate-category classification and end-to-end pipeline tests. It is a standalone tool: it does not touch the API,
web app, database or CV services, and it needs only Python, Pillow and NumPy.

- Every plate image carries a magenta/black **DEMO strip** with white condensed capitals (`DEMO - SYNTHETIC` on one line for wide plates, `DEMO` over `SYNTHETIC` for narrow ones), placed below and outside the OCR region. Glyphs are 76 canvas px tall so they stay at least 10 px tall in the final image.
- Layouts, colours and identifier formats are **proposed synthetic designs**. No official Somali plate standard is cited or claimed.
- No seals, emblems, QR codes, holograms, DigSig features or other authenticity mechanisms are drawn.
- Identifiers are invented. A guard list rejects plates that equal the repository's fictional seed plates.
- Output files carry `SYNTHETIC-DEMO` markers (JPEG comment, PNG text chunk) and a `DATASET_NOTICE.md`.
- The default output folder, `data/synthetic/`, is gitignored.

## Provenance of each rule

| Source | Content |
|---|---|
| Official | None. The repository cites no Somali plate regulation. |
| Repository convention | `packages/shared/src/plate.ts` (pattern, OCR confusion table, `Y -> M`), `seed.ts` fictional plates, `VEHICLE_CATEGORIES`, `status.ts` (tax `GREEN/RED/GRAY`, licence `valid/expired/unknown`), source labels `simulated/recorded/live` |
| Proposed synthetic design | Canvas sizes, colours, group formats, DEMO strip design, alphabet, splits, augmentation ranges, fixture scenarios |

## Plate categories

| Category | Class | Body px | Canvas px (body + strip) | Lines | Format | Normalised length | DEMO strip text |
|---|---:|---|---|---:|---|---:|---|
| car | 0 | 800x160 | 800x260 | 1 | `LLL NNNN` | 7 | `DEMO - SYNTHETIC` |
| motorcycle | 1 | 440x270 | 440x460 | 2 | `LL` / `NNNNN` | 7 | `DEMO` / `SYNTHETIC` |
| bajaj | 2 | 600x160 | 600x350 | 1 | `LL NNNN` | 6 | `DEMO` / `SYNTHETIC` |
| commercial | 3 | 800x160 | 800x260 | 1 | `LL NNNNN` | 7 | `DEMO - SYNTHETIC` |
| government | 4 | 720x160 | 720x260 | 1 | `LLL NNN` | 6 | `DEMO - SYNTHETIC` |
| other (taxi, ambulance subtypes) | 5 | 640x160 | 640x350 | 1 | `LL NNN` | 5 | `DEMO` / `SYNTHETIC` |

Body aspect ratios are unchanged from the P2.4B design. The strip was made taller in P2.4C-R1 (it was 50-60 px with ~19 px text) so that the
approved 10 px glyph-height criterion can be met. The "NOT A REAL PLATE" phrase and the in-strip category label were dropped: they cannot be
set at 10 px on plates this narrow. The dataset notice, sidecar `notice` field and file markers carry that message instead.

All formats satisfy the pattern in `plate.ts` (`^[A-Z]{2,4}\d{3,6}[A-Z]{0,2}$`). Letter prefixes are drawn from the same pool
for every category, so category cannot be guessed from text.

## Identity and normalisation

- Default ("simple") letters: `A C E F H J K M N P R T U V W X`, none of which is a key of the OCR confusion table. `--confusable` uses A-Z and guarantees at least one of `O I B S Y D Q L Z G` per plate.
- `exact_text` is what is rendered (single line: groups joined by a space; two lines: joined by `\n`). `normalized` is alphanumeric only (the lookup form). `ocr_key` is the confusion-folded form, kept for comparison only and never used as ground truth.
- All plates in a dataset have distinct text and OCR key and a pairwise edit distance of at least `min_edit_distance` (2), which is stricter than the cross-split requirement.

Observed in `plate.ts` (not changed here): `isValidSomaliPlate` rejects the letter-digit-letter shapes (`M3L91`) that `formatPlate` and the seed
accept; `normalizePlate` would fold DEMO strip text into a plate if a whole-plate OCR read it (hence the strip sits outside the OCR
region); and the global `Y -> M` fold makes `M` and `Y` plates collide (hence the simple alphabet).

## Pipeline

1. **Plan:** split assignment first (seeded permutation per category), then identities with conflict checks.
2. **Render plate:** Pillow, flat design, embedded default font (name and SHA-256 recorded; system fonts are never copied).
3. **Compose scene:** procedural road, sky, buildings and a drawn vehicle per category. Plate warped with a perspective homography.
4. **Degrade:** brightness/contrast, shadow, occlusion (never over the strip), motion blur, low resolution, noise, JPEG.
5. **Validate (on the decoded JPEG):** see below. A failing sample is re-sampled, then generation stops with an error.
6. **Write:** images, YOLO labels, OCR crops, sidecars streamed to disk; fixtures, splits, manifest last.

Geometry: the plate quad, OCR quad and strip quad are tracked through every transform as 3x3 homographies. Boxes are the min/max of the
transformed corners, clipped to the image. Each box is checked against a separately rasterised, 8x supersampled warp of the plate
(IoU >= 0.98).

## Rejection checks (per sample, measured on the decoded final JPEG)

| Check | Threshold | How it is measured |
|---|---|---|
| DEMO glyph height | >= 10 px | min over text lines of the glyph (capital letter) height: the smaller of the ink extent measured on the strip rectified at 3x, and the clean glyph height times the strip's smallest local vertical scale. It is not the band height. |
| DEMO text contrast | >= 40 / 255 | median luminance of glyph-core pixels minus median luminance of the black background beside them, from the clean glyph mask warped onto the tracked strip quad; minimum over lines |
| DEMO strip visibility | >= 90% | in-frame fraction x unoccluded fraction x fraction of glyph segments (10 per line) whose own contrast is >= 40 |
| Strip correlation (supplementary) | >= 0.5 | normalised cross-correlation with the clean strip; it does not replace the three checks above |
| Plate visible | >= 85% | quad clipped to the frame |
| bbox / mask IoU | >= 0.98 | corner box vs 8x supersampled rasterised mask |
| Plate box inside vehicle box; corner shift <= 18% of width | | |

Dataset audit (`validate-dataset`): counts per split/category, label syntax and ranges, class ids, sidecar/TSV agreement, no DEMO text in OCR
ground truth, markers present, strip legibility re-measured from the stored files, leakage, and every file hash against the manifest.

## Registry and tax fixtures (fictional, isolated)

`fixtures/{registry,tax,lookup_cases}.json` use the `synthetic-fixtures` namespace and `synfx-` ids and are flagged `operational_import: false`.
Status names mirror `status.ts`; registration, licence and tax status are separate fields.

Outcomes of `synth.fixtures.lookup` (a test fixture, not production logic):

| Outcome | When |
|---|---|
| `registered_tax_green` / `registered_tax_red` | confident **exact** match and derived tax status GREEN / RED |
| `no_registry_match` | confident read, **complete and available** registry, nothing within `near_candidate_distance` |
| `manual_review` | low confidence, fuzzy / OCR-folded / ambiguous match, incomplete or unavailable registry, unknown (GRAY) tax, short text |

The confidence threshold (`fixtures.confidence_threshold_TEST_ONLY`, default 0.75) is a configurable test value, **not** a validated operational
threshold. Every result carries `testOnly: true` and `establishesViolation: false`. Pilot scenario counts come out of per-split largest-remainder
rounding (60 green, 29 red, 19 no-match, 12 review, plus one extra `registry_unavailable` review case) rather than exactly 60/30/18/12.

## Known limitations

- Scenes are drawn shapes; the gap to real CCTV is large. Use the output for generator and pipeline validation, not production training.
- Derivatives re-render the scene (new colours, placement and lighting) rather than only degrading the base image; they share scene id, identity and split.
- JPEG byte-reproducibility holds for the same Pillow/libjpeg build (recorded in the manifest).
- Plate designs are fictional and say nothing about real plate appearance.
- DEMO legibility is measured with the three approved criteria above plus a supplementary correlation; no OCR is run on the strip.
- The taller strip makes plates look less like real ones (the strip is 38-54% of the plate height), and the plate box includes it.
