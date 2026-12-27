#!/usr/bin/env python3
"""SOMGOV Demo Traffic — MetaDrive required.

Renders MetaDrive RGB (grass + asphalt, no buildings), writes the latest JPEG
frame for the console CCTV panel, and posts 3 plate locks (GREEN/RED/GREEN)
to /detections/ingest as source=simulated.
"""

from __future__ import annotations

import json
import math
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

import numpy as np

API_URL = os.environ.get("API_URL", "http://127.0.0.1:4000").rstrip("/")
TOKEN = os.environ.get("CV_INGEST_TOKEN", "dev-cv-ingest-token").strip()
CAMERA_ID = os.environ.get("DEMO_TRAFFIC_CAMERA_ID", "cam-km4")
HZ = float(os.environ.get("DEMO_TRAFFIC_HZ", "12"))
FRAME_DIR = Path(os.environ.get("DEMO_TRAFFIC_FRAME_DIR", r"d:\govtech\data\demo-traffic"))
FRAME_PATH = FRAME_DIR / "frame.jpg"
STATUS_PATH = FRAME_DIR / "status.json"


def log(msg: str) -> None:
    print(msg, flush=True)


def load_json_env(name: str, default: Any) -> Any:
    raw = os.environ.get(name)
    if not raw:
        return default
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return default


PLATES: list[dict[str, str]] = load_json_env(
    "DEMO_TRAFFIC_PLATES",
    [
        {"plate": "MGD-4821", "vehicleClass": "car", "taxStatus": "GREEN"},
        {"plate": "BN-2290", "vehicleClass": "truck", "taxStatus": "RED"},
        {"plate": "HJ-4402", "vehicleClass": "bajaj", "taxStatus": "GREEN"},
    ],
)[:3]


def post_detection(plate: str, vehicle_class: str, track_id: str, tick: int) -> None:
    ocr = 0.9 + (math.sin(tick / 4.0 + hash(track_id) % 5) * 0.03)
    body = {
        "cameraId": CAMERA_ID,
        "plateRaw": plate,
        "vehicleClass": vehicle_class
        if vehicle_class
        in {"car", "motorcycle", "bajaj", "bus", "truck", "government", "commercial", "other"}
        else "car",
        "detectionConfidence": 0.94,
        "ocrConfidence": max(0.82, min(0.98, ocr)),
        "source": "simulated",
        "trackId": track_id,
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
    }
    data = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        f"{API_URL}/detections/ingest",
        data=data,
        headers={"Content-Type": "application/json", "x-cv-token": TOKEN},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=12) as resp:
            resp.read()
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:200]
        log(f"ERROR=ingest {exc.code}: {detail}")
    except Exception as exc:  # noqa: BLE001
        log(f"ERROR={exc}")


def save_frame(arr: np.ndarray) -> None:
    from PIL import Image

    FRAME_DIR.mkdir(parents=True, exist_ok=True)
    img = np.asarray(arr)
    if img.ndim == 4:
        # MetaDrive stacks recent frames on the last axis
        img = img[..., -1]
    if img.ndim == 3 and img.shape[0] in (3, 4) and img.shape[-1] not in (3, 4):
        img = np.transpose(img[:3], (1, 2, 0))
    if np.issubdtype(img.dtype, np.floating):
        # RGBCamera returns float32 in ~[0, 1]
        img = (np.clip(img, 0.0, 1.0) * 255.0).astype(np.uint8)
    else:
        img = np.clip(img, 0, 255).astype(np.uint8)
    Image.fromarray(img).save(FRAME_PATH, quality=85, optimize=True)


def write_status(tick: int, tracks: list[str]) -> None:
    FRAME_DIR.mkdir(parents=True, exist_ok=True)
    STATUS_PATH.write_text(
        json.dumps(
            {
                "engine": "metadrive",
                "source": "simulated",
                "tick": tick,
                "tracks": tracks,
                "frame": str(FRAME_PATH),
                "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            }
        ),
        encoding="utf-8",
    )


def require_metadrive() -> None:
    try:
        import metadrive  # noqa: F401
        from metadrive.component.sensors.rgb_camera import RGBCamera  # noqa: F401
        from metadrive.envs.metadrive_env import MetaDriveEnv  # noqa: F401
    except Exception as exc:  # noqa: BLE001
        log("ERROR=MetaDrive is required. Install with Python 3.10:")
        log("ERROR=  py -3.10 -m venv D:\\mdvenv")
        log("ERROR=  D:\\mdvenv\\Scripts\\python.exe -m pip install metadrive-simulator")
        log(f"ERROR=import failed: {exc}")
        raise SystemExit(2) from exc


def run_metadrive() -> int:
    from metadrive.component.sensors.rgb_camera import RGBCamera
    from metadrive.envs.metadrive_env import MetaDriveEnv

    tracks = [f"md-{i + 1}" for i in range(len(PLATES))]
    log("ENGINE=metadrive")
    log(f"TRACKS={json.dumps(tracks)}")

    # MetaDrive world: asphalt roads on green grass plains (no city buildings).
    env = MetaDriveEnv(
        dict(
            use_render=False,
            image_observation=True,
            traffic_density=0.25,
            num_scenarios=1,
            start_seed=int(os.environ.get("DEMO_TRAFFIC_SEED", "11")),
            accident_prob=0,
            random_traffic=True,
            vehicle_config=dict(image_source="rgb_camera"),
            sensors=dict(rgb_camera=(RGBCamera, 960, 540)),
        )
    )

    result = env.reset()
    obs = result[0] if isinstance(result, tuple) else result
    tick = 0
    # Target ~12fps video; never sleep longer than one frame budget
    period = max(0.05, 1.0 / max(HZ, 8.0))
    log("READY=metadrive video")

    try:
        while True:
            t0 = time.perf_counter()
            steering = 0.1 * math.sin(tick / 22.0)
            throttle = 0.45
            step = env.step([steering, throttle])
            if isinstance(step, tuple) and len(step) >= 5:
                obs, _reward, terminated, truncated, _info = step
            elif isinstance(step, tuple) and len(step) >= 4:
                obs, _reward, done, _info = step
                terminated, truncated = done, False
            else:
                obs, terminated, truncated = step, False, False

            frame = obs["image"] if isinstance(obs, dict) and "image" in obs else None
            if frame is not None:
                try:
                    save_frame(frame)
                except Exception as exc:  # noqa: BLE001
                    log(f"ERROR=frame save: {exc}")
            else:
                try:
                    top = env.render(mode="topdown")
                    if top is not None:
                        save_frame(top)
                except Exception as exc:  # noqa: BLE001
                    log(f"ERROR=topdown: {exc}")

            if tick % 8 == 0:
                write_status(tick, tracks)

            # Plate ingest less often than video so HTTP does not stall the stream
            if tick % 6 == 0:
                for i, plate_row in enumerate(PLATES):
                    post_detection(
                        plate_row["plate"],
                        plate_row.get("vehicleClass", "car"),
                        tracks[i],
                        tick,
                    )

            done = False
            if isinstance(terminated, dict):
                done = bool(terminated.get("__all__"))
            else:
                done = bool(terminated) or bool(truncated)
            if done:
                result = env.reset()
                obs = result[0] if isinstance(result, tuple) else result
                log("RESET=scenario")

            tick += 1
            if tick % 30 == 0:
                log(f"TICK={tick} frame={FRAME_PATH.exists()}")
            elapsed = time.perf_counter() - t0
            delay = period - elapsed
            if delay > 0:
                time.sleep(delay)
    finally:
        env.close()
    return 0


def main() -> int:
    log(f"DEMO_TRAFFIC MetaDrive camera={CAMERA_ID} api={API_URL} plates={len(PLATES)}")
    require_metadrive()
    return run_metadrive()


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        log("ERROR=interrupted")
        sys.exit(0)
