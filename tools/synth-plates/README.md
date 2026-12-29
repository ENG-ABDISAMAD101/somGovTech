# synth-plates: synthetic DEMO plate dataset generator

Generates **fictional** Somali-style number plates and procedural vehicle scenes for plate detection, OCR and
pipeline tests. CPU only; Python standard library + Pillow + NumPy. See `docs/synthetic-data.md` for the full design.

> **Every plate carries a magenta/black DEMO strip ("DEMO - SYNTHETIC" in white capitals at least 10 px tall in every accepted image).** Layouts are generic
> fictional designs. They are **not** verified Somali standards and reproduce no seals, emblems, QR codes, holograms or
> other security features. Identifiers are invented. Never use the output as real registration marks.

## Commands (run from `tools/synth-plates/`)

```
python -m synth validate-config [--config config/pilot.json]
python -m synth plan [--show N] [--confusable] [--seed S]      # plan splits + identities, renders nothing
python -m synth generate --smoke --out <dir>                    # 18 bases x 2 images, for checking the toolchain
python -m synth generate --max-images 480 --out <dir>           # the full pilot (480 images); needs the explicit cap
python -m synth validate-dataset <dir>                          # audit a generated dataset
python -m unittest discover -s tests -t .                       # unit tests
```

`generate` refuses non-empty output directories (it never overwrites or deletes) and refuses runs above
`--max-images` (default 100). Default output is `data/synthetic/<dataset_id>/` (gitignored).

## Layout of a generated dataset

```
vehicle_det/{images,labels}/{train,val,test}  + data.yaml   YOLO, one class per plate category
plate_det/{images,labels}/{train,val,test}    + data.yaml   YOLO, single class "plate" (whole plate incl. DEMO strip)
ocr/images/{split}/*.png, ocr/labels.{split}.tsv            rectified OCR-region crops; exact_text and normalized_text
meta/{split}/*.json                                         per-sample sidecar (quads, boxes, text, augmentation, checks)
fixtures/{registry,tax,lookup_cases}.json                   fictional `synfx-` registry/tax fixtures
splits.json, manifest.json, run_report.json, DATASET_NOTICE.md
```

## Key rules

- Splits are assigned **before** rendering; derivatives inherit their parent's split; text, OCR key and scene never cross splits.
- `exact_text` (as rendered; `\n` between lines of two-line plates) is reported separately from `normalized_text` (alphanumeric lookup text).
  Confusable characters are never folded in ground truth; the folded `ocr_key` is stored only for comparison.
- The default alphabet excludes letters that OCR confuses (O Q D I L Z S B G Y). `--confusable` adds them.
- Tax and registration status come only from the deterministic lookup in `synth/fixtures.py`, never from an image.
  Low-confidence, fuzzy, ambiguous or unverifiable observations return `manual_review`. The confidence threshold in the config is
  **test-only**, and nothing here establishes a violation.
- Fonts: Pillow's embedded font by default. `--font` may point at a local font; its name and SHA-256 are recorded and it is never copied.
- Samples that fail a check (box/mask IoU < 0.98, DEMO glyph height < 10 px, DEMO contrast < 40/255, strip visibility < 90%, etc.) are rejected and re-sampled, up to
  `max_retries`, then generation stops with an error.
