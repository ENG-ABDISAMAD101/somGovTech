# Phase 4–10 status

## Completed without live Kaggle

| Phase | Code | Offline / local verify |
| --- | --- | --- |
| 4 Plates + OCR | `plates.py`, `anpr_pipeline.py` | **PASSED** 15/15 simulated OCR (`scripts/phase4_offline_ocr.py`) |
| 5 Sim registry | `POST /carla/sim/seed` | **PASSED** |
| 6 Tax display | `tax_verify` + API displayStatus | **PASSED** (unit + e2e) |
| 7 Backend | `routes/carla.ts` + WS `carla-anpr` | **PASSED** |
| 8 Dashboard | `/carla-cctv` | **PASSED** (HTTP 200) |
| 9 Tracking/dedupe | ByteTrack + `EventDeduper` | **PASSED** offline bench (`scripts/phase9_bench.py`) |
| 10 E2E | Publisher → API → feed/analytics/RBAC | **PASSED** simulated (`carla-e2e-verify.mjs`) |

## Still deferred (needs live GPU)

| Item | Script |
| --- | --- |
| Live Unreal RGB plate OCR evidence | `kaggle/phase4_mini.py` |
| Live multi-vehicle T4 FPS | `kaggle/phase9_bench_live.py` |
| Live bridge Kaggle → public API | set `SOMGOV_API_URL` tunnel |

## Restart sequence (when GPU returns)

1. Start GPU session (Run cell).
2. Restore Vulkan ICD + launch CARLA 0.9.15 as user `carla` (see `RESTART.md`).
3. Unpack latest `carla_cctv` package + `phase4_mini.py` / `phase9_bench_live.py`.
4. `python /kaggle/working/phase4_mini.py` with `carla310`.
5. Locally ensure seed + tunnel; set `SOMGOV_API_URL` on Kaggle bridge.
