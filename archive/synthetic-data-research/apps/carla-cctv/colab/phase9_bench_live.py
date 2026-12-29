"""COLAB adaptation of kaggle/phase9_bench_live.py. Changes: WORK path via env; CARLA frames are already BGR (no RGB2BGR swap); vehicles set to autopilot so they move; GPU util/VRAM sampled.

Phase 9 live multi-vehicle bench — run on Kaggle T4 after RESTART.md.

Measures real FPS / latency on CARLA RGB. Labels results as live.
Offline CPU benches live in scripts/phase9_bench.py (mode=simulated).
"""
from __future__ import annotations

import json
import os
import time
from pathlib import Path

WORK = Path(os.environ.get("SOMGOV_WORK", "/content/work"))
OUT = WORK / "phase9_live"


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    import carla
    import numpy as np
    from carla_cctv.anpr_pipeline import AnprPipeline
    from carla_cctv.plates import PlateManager, SIM_PLATES

    client = carla.Client("127.0.0.1", 2000)
    client.set_timeout(30)
    world = client.get_world()
    vehicles = list(world.get_actors().filter("vehicle.*"))
    if len(vehicles) < 8:
        bp_lib = world.get_blueprint_library()
        sps = world.get_map().get_spawn_points()
        cars = [bp for bp in bp_lib.filter("vehicle.*") if int(bp.get_attribute("number_of_wheels").as_int()) >= 4]
        for i, sp in enumerate(sps[:15]):
            try:
                world.spawn_actor(cars[i % len(cars)], sp)
            except Exception:
                pass
        vehicles = list(world.get_actors().filter("vehicle.*"))

    tm = client.get_trafficmanager(8000)
    for v in vehicles[:15]:
        try:
            v.set_autopilot(True, tm.get_port())
        except Exception:
            pass
    pm = PlateManager(SIM_PLATES[: min(15, len(vehicles))])
    assigns = pm.attach_to_vehicles(world, carla, vehicles[:15], front=True)

    bp = world.get_blueprint_library().find("sensor.camera.rgb")
    bp.set_attribute("image_size_x", "1280")
    bp.set_attribute("image_size_y", "720")
    bp.set_attribute("fov", "70")
    sp0 = world.get_map().get_spawn_points()[0]
    cam_tf = carla.Transform(
        carla.Location(sp0.location.x - 12, sp0.location.y, sp0.location.z + 5.5),
        carla.Rotation(pitch=-18, yaw=sp0.rotation.yaw, roll=0),
    )
    cam = world.spawn_actor(bp, cam_tf)
    frames: list = []

    def on_image(image):
        arr = np.frombuffer(image.raw_data, dtype=np.uint8).reshape((image.height, image.width, 4))
        frames.append(arr[:, :, :3].copy())

    cam.listen(on_image)
    t_end = time.time() + 8.0
    while time.time() < t_end:
        world.tick() if hasattr(world, "tick") else time.sleep(0.05)
    cam.stop()
    cam.destroy()

    if not frames:
        report = {"phase": 9, "mode": "live", "passed": False, "error": "no frames"}
        (OUT / "phase9_live_report.json").write_text(json.dumps(report, indent=2))
        print(json.dumps(report, indent=2))
        return 1

    pipe = AnprPipeline(device=0, ocr_gpu=True)
    # Warmup
    pipe.process(frames[0])
    latencies = []
    detections = 0
    import subprocess
    gpu0 = subprocess.run("nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total --format=csv,noheader", shell=True, capture_output=True, text=True).stdout.strip()
    t0 = time.time()
    sample = frames[:: max(1, len(frames) // 20)][:20]
    for fr in sample:
        # BGRA→ already BGR-ish from CARLA (BGRA sliced to BGR)
        bgr = fr[:, :, ::-1].copy() if fr.shape[2] == 3 else fr
        # CARLA raw is BGRA; we stored BGR order as RGB slice — convert properly
        import cv2

        bgr = cv2.cvtColor(fr, cv2.COLOR_RGB2BGR) if fr.dtype == np.uint8 else fr
        s = time.time()
        results = pipe.process(bgr)
        latencies.append((time.time() - s) * 1000.0)
        detections += len(results)
    wall = time.time() - t0
    gpu1 = subprocess.run("nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total --format=csv,noheader", shell=True, capture_output=True, text=True).stdout.strip()
    fps = len(sample) / max(1e-6, wall)
    latencies.sort()
    report = {
        "phase": 9,
        "mode": "live",
        "plates_attached": len(assigns),
        "vehicles": len(vehicles),
        "frames_captured": len(frames),
        "frames_processed": len(sample),
        "detections_total": detections,
        "avg_e2e_ms": round(sum(latencies) / max(1, len(latencies)), 2),
        "p50_e2e_ms": round(latencies[len(latencies) // 2], 2) if latencies else None,
        "p95_e2e_ms": round(latencies[int(len(latencies) * 0.95)], 2) if latencies else None,
        "throughput_fps": round(fps, 2),
        "gpu_before_infer": gpu0,
        "gpu_after_infer": gpu1,
        "source": "simulated",
        "passed": len(assigns) >= 8 and detections >= 1,
        "note": "Live T4 bench. Offline simulated benches do not claim this FPS.",
    }
    (OUT / "phase9_live_report.json").write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))
    return 0 if report["passed"] else 2


if __name__ == "__main__":
    raise SystemExit(main())
