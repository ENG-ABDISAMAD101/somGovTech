#!/usr/bin/env python3
"""PHASE 2 — One RGB CCTV on existing CARLA 0.9.15 (Kaggle).

Does NOT reload the map or respawn vehicles.
Requires: carla 0.9.15 client, RPC :2000, LD_LIBRARY_PATH for server already set.

Usage (Kaggle carla310 env):
  /kaggle/working/miniconda/envs/carla310/bin/python phase2_one_camera.py
"""

from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

# Allow importing apps/carla-cctv package when script lives under kaggle/
ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

# libtiff.so.5 compat for gezp wheel on newer Ubuntu
os.system(
    "ln -sf /lib/x86_64-linux-gnu/libtiff.so.6 /usr/lib/x86_64-linux-gnu/libtiff.so.5 2>/dev/null; "
    "ldconfig 2>/dev/null || true"
)


def main() -> int:
    from carla_cctv.camera_manager import CameraConfig, CameraManager

    out_dir = Path(os.environ.get("SOMGOV_EVIDENCE_DIR", "/kaggle/working"))
    out_png = out_dir / "phase2_cctv_frame.png"
    out_meta = out_dir / "phase2_cctv_meta.json"

    mgr = CameraManager(host=os.environ.get("CARLA_HOST", "127.0.0.1"), port=int(os.environ.get("CARLA_PORT", "2000")))
    if not mgr.connect(load_map=False):
        print("PHASE2_FAIL", mgr.error)
        return 1

    # Version gate — never mix 0.9.16 client with 0.9.15 server
    if "0.9.15" not in mgr.server_version or "0.9.15" not in mgr.client_version:
        print("PHASE2_FAIL version mismatch", mgr.server_version, mgr.client_version)
        mgr.close()
        return 2

    cfg = CameraConfig(
        camera_id="cam-cctv-01",
        width=1280,
        height=720,
        fov=90.0,
        pitch=-18.0,
        mount_height_m=6.5,
    )
    if not mgr.spawn_camera(cfg):
        print("PHASE2_FAIL spawn", mgr.error)
        mgr.close()
        return 3

    # Warm a few ticks then wait for a real RGB frame
    mgr.tick(5)
    frame = mgr.wait_for_frame(timeout_s=20.0)
    if frame is None or frame.bgr is None:
        print("PHASE2_FAIL no frame")
        mgr.close()
        return 4

    h, w = frame.bgr.shape[:2]
    mean = float(frame.bgr.mean())
    # Reject pure black / empty buffer
    if mean < 2.0 or w < 100 or h < 100:
        print("PHASE2_FAIL empty frame mean=", mean, "shape=", frame.bgr.shape)
        mgr.close()
        return 5

    saved = mgr.save_evidence(out_png, frame)
    meta = {
        **mgr.status(),
        "evidence_path": str(saved) if saved else None,
        "frame_mean": mean,
        "frame_shape": [h, w, int(frame.bgr.shape[2])],
        "phase": 2,
        "accepted": True,
        "note": "RGB from CARLA sensor.camera.rgb — source=simulated",
    }
    out_meta.write_text(json.dumps(meta, indent=2))
    print("PHASE2_OK")
    print(json.dumps(meta, indent=2))
    # Keep camera alive for downstream phases; do not destroy world vehicles
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
