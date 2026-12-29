#!/usr/bin/env python3
"""PHASE 2 standalone — paste/run on Kaggle carla310 (no local package import)."""

from __future__ import annotations

import json
import os
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

os.system(
    "ln -sf /lib/x86_64-linux-gnu/libtiff.so.6 /usr/lib/x86_64-linux-gnu/libtiff.so.5 2>/dev/null; "
    "ldconfig 2>/dev/null || true"
)

FEED_TYPE = "simulated"
OUT_DIR = Path("/kaggle/working")
HOST = os.environ.get("CARLA_HOST", "127.0.0.1")
PORT = int(os.environ.get("CARLA_PORT", "2000"))


def main() -> int:
    import carla

    client = carla.Client(HOST, PORT)
    client.set_timeout(20.0)
    sv, cv = str(client.get_server_version()), str(client.get_client_version())
    print("server", sv, "client", cv)
    if "0.9.15" not in sv or "0.9.15" not in cv:
        print("PHASE2_FAIL version mismatch")
        return 2

    world = client.get_world()
    map_name = world.get_map().name
    print("map", map_name)

    # Destroy leftover phase2 camera if any
    for a in world.get_actors().filter("sensor.camera.rgb"):
        try:
            if a.attributes.get("role_name") == "somgov-cctv-01":
                a.stop()
                a.destroy()
        except Exception:
            pass

    bp = world.get_blueprint_library().find("sensor.camera.rgb")
    bp.set_attribute("image_size_x", "1280")
    bp.set_attribute("image_size_y", "720")
    bp.set_attribute("fov", "90")
    if bp.has_attribute("role_name"):
        bp.set_attribute("role_name", "somgov-cctv-01")

    spawns = world.get_map().get_spawn_points()
    base = spawns[0] if spawns else carla.Transform()
    yaw = base.rotation.yaw
    forward = base.get_forward_vector()
    loc = carla.Location(
        x=base.location.x - forward.x * 12.0,
        y=base.location.y - forward.y * 12.0,
        z=base.location.z + 6.5,
    )
    try:
        hit = world.ground_projection(loc, 50.0)
        if hit is not None:
            loc.z = hit.location.z + 6.5
    except Exception:
        pass
    transform = carla.Transform(loc, carla.Rotation(pitch=-18.0, yaw=yaw, roll=0.0))

    holder = {"frame": None, "id": 0}

    def on_image(image):
        arr = np.frombuffer(image.raw_data, dtype=np.uint8).reshape((image.height, image.width, 4))
        bgr = np.ascontiguousarray(arr[:, :, :3].copy())
        holder["id"] += 1
        holder["frame"] = bgr

    cam = world.spawn_actor(bp, transform)
    cam.listen(on_image)
    print("camera spawned", cam.id, transform)

    settings = world.get_settings()
    deadline = time.time() + 20.0
    while time.time() < deadline and holder["frame"] is None:
        if settings.synchronous_mode:
            world.tick()
        else:
            world.wait_for_tick(seconds=2.0)
        time.sleep(0.05)

    # Extra ticks for a fresh frame
    for _ in range(10):
        if settings.synchronous_mode:
            world.tick()
        else:
            world.wait_for_tick(seconds=2.0)
        time.sleep(0.02)

    frame = holder["frame"]
    if frame is None:
        print("PHASE2_FAIL no frame")
        cam.stop()
        cam.destroy()
        return 4

    mean = float(frame.mean())
    h, w = frame.shape[:2]
    if mean < 2.0:
        print("PHASE2_FAIL empty frame mean=", mean)
        cam.stop()
        cam.destroy()
        return 5

    out_png = OUT_DIR / "phase2_cctv_frame.png"
    try:
        import cv2

        cv2.imwrite(str(out_png), frame)
        evidence = str(out_png)
    except Exception:
        ppm = OUT_DIR / "phase2_cctv_frame.ppm"
        rgb = frame[:, :, ::-1]
        with open(ppm, "wb") as f:
            f.write(f"P6\n{w} {h}\n255\n".encode("ascii"))
            f.write(np.ascontiguousarray(rgb).tobytes())
        evidence = str(ppm)

    meta = {
        "phase": 2,
        "accepted": True,
        "source": FEED_TYPE,
        "camera_id": "cam-cctv-01",
        "server_version": sv,
        "client_version": cv,
        "map": map_name,
        "resolution": [w, h],
        "fov": 90,
        "frame_id": holder["id"],
        "frame_mean": mean,
        "evidence_path": evidence,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "camera_actor_id": cam.id,
        "note": "RGB from CARLA sensor.camera.rgb — source=simulated",
    }
    (OUT_DIR / "phase2_cctv_meta.json").write_text(json.dumps(meta, indent=2))
    print("PHASE2_OK")
    print(json.dumps(meta, indent=2))
    # Leave camera running for later phases
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
