# Phase 2 acceptance — CARLA RGB CCTV camera

**Status:** PASSED (Kaggle T4, 2026-12-18)

## Verified console output

```text
0.9.15 0.9.15
Carla/Maps/Town10HD_Opt
cam 40
PHASE2_OK
```

## Meta (`/kaggle/working/phase2_cctv_meta.json`)

| Field | Value |
| --- | --- |
| accepted | true |
| source | `simulated` |
| camera_id | `cam-cctv-01` |
| server_version | 0.9.15 |
| client_version | 0.9.15 |
| map | Carla/Maps/Town10HD_Opt |
| resolution | 1280 × 720 |
| fov | 90 |
| frame_id | 9 |
| frame_mean | ~152.71 (non-black) |
| evidence_path | `/kaggle/working/phase2_cctv_frame.ppm` |
| camera_actor_id | 40 |
| timestamp | 2026-12-18T14:08:01.792391+00:00 |

## Script

`phase2_mini.py` (also in this folder) — RGB sensor, in-memory capture, evidence frame only.

## Next

Phase 3 — pretrained vehicle detection on this evidence / live frames.
