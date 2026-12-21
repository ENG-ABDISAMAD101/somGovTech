"""Honest local low-spec CARLA smoke test (Intel iGPU).

Measures whether CarlaUE4 starts and what tick/FPS we get with:
  Low quality, 640x360 off-screen, 10 vehicles.

Writes D:\\CARLA\\lowspec_result.json — never fakes success.
"""

from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

RESULT = Path(r"D:\CARLA\lowspec_result.json")


def write(result: dict) -> None:
    RESULT.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps(result, indent=2))


def main() -> int:
    host = os.getenv("CARLA_HOST", "127.0.0.1")
    port = int(os.getenv("CARLA_PORT", "2000"))
    out: dict = {
        "ok": False,
        "started": False,
        "connected": False,
        "vehicles_spawned": 0,
        "frames": 0,
        "duration_s": 0.0,
        "fps_estimate": 0.0,
        "map": "",
        "error": None,
        "gpu_note": "Intel UHD 620 ~1GB — Low/640x360/RenderOffScreen expected",
    }
    try:
        import carla  # type: ignore
    except ImportError as exc:
        out["error"] = f"carla import failed: {exc}"
        write(out)
        return 1

    try:
        client = carla.Client(host, port)
        client.set_timeout(30.0)
        version = client.get_server_version()
        out["started"] = True
        out["server_version"] = version
    except Exception as exc:  # noqa: BLE001
        out["error"] = f"cannot connect {host}:{port}: {exc}"
        write(out)
        return 2

    try:
        world = client.get_world()
        # Prefer a light town if available
        for town in ("Town01", "Town02", "Town03", "Town10HD_Opt", "Town10HD"):
            try:
                world = client.load_world(town)
                out["map"] = town
                break
            except Exception:  # noqa: BLE001
                continue
        if not out["map"]:
            out["map"] = world.get_map().name

        settings = world.get_settings()
        settings.synchronous_mode = True
        settings.fixed_delta_seconds = 0.05  # 20 Hz target
        settings.no_rendering_mode = False
        world.apply_settings(settings)

        tm = client.get_trafficmanager(8000)
        tm.set_synchronous_mode(True)
        tm.set_global_distance_to_leading_vehicle(3.0)

        bp_lib = world.get_blueprint_library()
        vehicles_bp = bp_lib.filter("vehicle.*")
        spawns = world.get_map().get_spawn_points()
        batch = []
        n = min(10, len(spawns), len(vehicles_bp))
        for i in range(n):
            bp = vehicles_bp[i % len(vehicles_bp)]
            bp.set_attribute("role_name", "autopilot")
            batch.append(
                carla.command.SpawnActor(bp, spawns[i]).then(
                    carla.command.SetAutopilot(carla.command.FutureActor, True, tm.get_port())
                )
            )
        results = client.apply_batch_sync(batch, True)
        actors = [world.get_actor(r.actor_id) for r in results if not r.error]
        out["vehicles_spawned"] = len(actors)

        # RGB camera tiny — for frame callback FPS
        cam_bp = bp_lib.find("sensor.camera.rgb")
        cam_bp.set_attribute("image_size_x", "640")
        cam_bp.set_attribute("image_size_y", "360")
        cam_bp.set_attribute("fov", "70")
        cam_bp.set_attribute("sensor_tick", "0.05")
        transform = carla.Transform(
            carla.Location(z=6.5),
            carla.Rotation(pitch=-18.0, yaw=0.0, roll=0.0),
        )
        if spawns:
            transform.location.x = spawns[0].location.x
            transform.location.y = spawns[0].location.y
            transform.location.z = spawns[0].location.z + 6.5
            transform.rotation.yaw = spawns[0].rotation.yaw
            transform.rotation.roll = 0.0
            transform.rotation.pitch = -18.0
        frames = {"n": 0}

        def on_image(_img):
            frames["n"] += 1

        cam = world.spawn_actor(cam_bp, transform)
        cam.listen(on_image)

        t0 = time.perf_counter()
        ticks = 0
        # Run ~20 seconds of sync ticks
        while time.perf_counter() - t0 < 20.0:
            world.tick()
            ticks += 1
        duration = time.perf_counter() - t0

        out["connected"] = True
        out["ok"] = frames["n"] > 0 or ticks > 0
        out["frames"] = frames["n"]
        out["ticks"] = ticks
        out["duration_s"] = round(duration, 3)
        out["fps_estimate"] = round(frames["n"] / duration, 2) if duration > 0 else 0.0
        out["tick_hz"] = round(ticks / duration, 2) if duration > 0 else 0.0
        out["error"] = None if out["ok"] else "no frames/ticks recorded"

        cam.stop()
        cam.destroy()
        for a in actors:
            try:
                a.destroy()
            except Exception:  # noqa: BLE001
                pass
        settings.synchronous_mode = False
        world.apply_settings(settings)
    except Exception as exc:  # noqa: BLE001
        out["error"] = f"runtime failure: {exc}"
        write(out)
        return 3

    write(out)
    return 0 if out["ok"] else 4


if __name__ == "__main__":
    sys.exit(main())
