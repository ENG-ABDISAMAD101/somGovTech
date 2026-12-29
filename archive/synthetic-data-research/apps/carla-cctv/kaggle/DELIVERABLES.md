# SOMGOV Live CCTV + AI ANPR — deliverables (Phase 4–10)

## Implementation summary

Built the remaining stack on top of verified Phase 1–3 CARLA work:

- Visible Somali-style `MOG-####` plate textures + CARLA mesh attachment (`plates.py`)
- ANPR pipeline: YOLOv8n vehicles → plate region → EasyOCR from RGB only (`anpr_pipeline.py`)
- Isolated Mongo simulation registry (`source: simulated`, `simulationEnvironment: carla`)
- Tax verification via existing `deriveTaxStatus` + licence expiry → dashboard PAID/UNPAID/EXPIRED
- Backend `/carla/*` routes + WebSocket channel `carla-anpr`
- Dashboard page `/carla-cctv`
- Bridge publisher with event dedupe (`bridge_publish.py`)
- Offline acceptance harnesses for Phases 4 / 9 / 10 (no live GPU required)

## Phases

| Phase | Status |
| --- | --- |
| 1–3 | PASSED (prior) |
| 4 Plates+OCR | **OFFLINE PASSED** (15/15 simulated textures). Live CARLA RGB still deferred (Kaggle wipe). |
| 5 Sim registry | **PASSED** — 15 plates seeded |
| 6 Tax engine | **PASSED** — MOG-1024 PAID, MOG-2045 UNPAID, MOG-3108 EXPIRED |
| 7 Backend | **PASSED** — event ingest + feed + RBAC |
| 8 Dashboard | **PASSED** — `/carla-cctv` serves 200 |
| 9 Multi-vehicle bench | **OFFLINE PASSED** (dedupe + multi-plate OCR). Live T4 FPS deferred. |
| 10 Full E2E | **SIMULATED E2E PASSED** (bridge→API→tax→analytics→RBAC). Live CARLA→UI deferred. |

## Offline acceptance commands

```bash
# Phase 4 OCR (simulated plates)
apps/carla-cctv/.venv310/Scripts/python.exe apps/carla-cctv/scripts/phase4_offline_ocr.py

# Phase 9 dedupe + multi-plate latency
apps/carla-cctv/.venv310/Scripts/python.exe apps/carla-cctv/scripts/phase9_bench.py

# Phase 10 API e2e (API must be on :4000)
node apps/api/scripts/carla-e2e-verify.mjs
```

Reports under `apps/carla-cctv/out/phase{4_offline,9_bench,10_e2e}/`.

## Files created/modified

**New:** `carla_cctv/plates.py`, `anpr_pipeline.py`, `tax_verify.py`, `bridge_publish.py`, `kaggle/phase4_mini.py`, `kaggle/phase9_bench_live.py`, `scripts/phase4_offline_ocr.py`, `scripts/phase9_bench.py`, `apps/api/src/routes/carla.ts`, `apps/api/scripts/seed-carla-sim.mjs`, `apps/api/scripts/carla-e2e-verify.mjs`, `apps/web/.../carla-cctv/page.tsx`

**Updated:** `carla_world.py`, `detect.py`, `app.ts`, `seed.ts`, `shell.tsx`, `i18n.ts`

## Models / libraries

- YOLOv8n (ultralytics) — vehicles
- Optional plate YOLO if available; else OpenCV heuristic ROI
- EasyOCR — plate text (RGB crop only; never GT)
- Pillow — plate textures
- ByteTrack — tracking
- EventDeduper — publish cooldown

## Mongo

- Reuses `vehicles`, `taxAssessments`, `taxPayments`, `vehicleLicenses`, `cameras`
- New: `carlaAnprEvents`
- All sim rows: `source: simulated`, `simulationEnvironment: carla`
- Detections never set `establishesViolation: true`

## API endpoints

- `POST /carla/sim/seed`
- `GET /carla/cameras`, `/cameras/:id/status`, `/cameras/:id/frame`
- `GET /carla/detections`, `/carla/anpr/events`
- `GET /carla/vehicles/:plate`, `/vehicles/:plate/tax-status`
- `GET /carla/traffic/analytics`
- `POST /carla/anpr/events`, `/carla/cameras/:id/heartbeat` (`x-cv-token`)

## Frontend

- `/carla-cctv` — dark surveillance UI, live frame, ANPR feed, tax colours, vehicle detail (RBAC owner)

## Verified measurements (local)

- Offline OCR: **15/15** MOG plates exact (simulated textures)
- Tax: MOG-1024 → PAID; MOG-2045 → UNPAID; MOG-3108 → EXPIRED
- E2E publish of all 15 plates → correct display statuses
- PUBLIC role denied ANPR events

## Still blocked on live Kaggle

1. Restore CARLA 0.9.15 + ICD per `RESTART.md`
2. Run `phase4_mini.py` + `phase9_bench_live.py` on T4
3. Point bridge `SOMGOV_API_URL` at a public tunnel (Kaggle cannot reach localhost)
