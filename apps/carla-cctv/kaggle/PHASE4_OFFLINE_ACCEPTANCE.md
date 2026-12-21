# Phase 4 offline acceptance — plate OCR (simulated)

**Mode:** `simulated` (Pillow-rendered Somali-style textures).  
**Not** live CARLA RGB — that remains deferred to Kaggle (`phase4_mini.py` + `RESTART.md`).

## Result

| Metric | Value |
| --- | --- |
| Exact OCR matches | **15 / 15** |
| Passed | **yes** (`>=12/15`) |
| Avg OCR latency (CPU) | ~3.0 s / plate |
| GT leaked into OCR? | **No** — GT used only for post-score |

Evidence: `apps/carla-cctv/out/phase4_offline/phase4_offline_report.json`  
Plate crops: `apps/carla-cctv/out/phase4_offline/evidence/`

## Reproduce

```bash
apps/carla-cctv/.venv310/Scripts/python.exe apps/carla-cctv/scripts/phase4_offline_ocr.py
```

## Live remaining

Restore CARLA on Kaggle T4 and run `phase4_mini.py` for live Unreal RGB evidence.
