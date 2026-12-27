# Phase 3 acceptance — vehicle detection on live CARLA RGB

**Status:** PASSED (Kaggle T4, 2026-12-18)

## Result

```text
PHASE3_OK
vehicle_count: 2
model: yolov8n.pt
device: cuda:0
latency_ms: 1625.41  (first-run incl. warmup)
capture: live_carla
source: simulated
```

## Detections

| class | confidence | xyxy |
| --- | --- | --- |
| car | 0.794 | [767, 482, 947, 659] |
| bus | 0.5912 | [587, 417, 691, 551] |

## Evidence

- Annotated frame: `/kaggle/working/phase3_vehicles.png`
- Meta: `/kaggle/working/phase3_meta.json`
- Script: `phase3_mini.py`

## Notes

- Pretrained YOLOv8n only — no training.
- Frame from live CARLA 0.9.15 RGB camera (not fabricated).
- OCR / actor ground-truth plates not used in this phase.
