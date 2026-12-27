"""CARLA Unreal world + fixed RGB CCTV sensors.

ONLY source of video pixels is sensor.camera.rgb from a live CARLA server.
No procedural city, no file-loop fake cars, no placeholder geometry.
"""

from __future__ import annotations

import logging
import math
import random
import threading
import time
from typing import Any

import numpy as np

from .cameras import CCTV_PRESETS, CctvPreset, get_preset
from .plates import PlateManager

log = logging.getLogger("carla_cctv.world")

WEATHER_PRESETS = {
    "sunny": dict(cloudiness=10.0, precipitation=0.0, precipitation_deposits=0.0,
                  wind_intensity=8.0, sun_azimuth_angle=220.0, sun_altitude_angle=55.0,
                  fog_density=2.0, fog_distance=80.0, wetness=0.0),
    "dusk": dict(cloudiness=25.0, precipitation=0.0, precipitation_deposits=0.0,
                 wind_intensity=10.0, sun_azimuth_angle=280.0, sun_altitude_angle=8.0,
                 fog_density=5.0, fog_distance=60.0, wetness=0.0),
    "night": dict(cloudiness=15.0, precipitation=0.0, precipitation_deposits=0.0,
                  wind_intensity=5.0, sun_azimuth_angle=0.0, sun_altitude_angle=-80.0,
                  fog_density=3.0, fog_distance=40.0, wetness=0.0),
    "rain": dict(cloudiness=80.0, precipitation=60.0, precipitation_deposits=40.0,
                 wind_intensity=35.0, sun_azimuth_angle=200.0, sun_altitude_angle=35.0,
                 fog_density=12.0, fog_distance=40.0, wetness=70.0),
}


class CarlaCctvSession:
    def __init__(
        self,
        host: str = "127.0.0.1",
        port: int = 2000,
        town: str = "Town10HD_Opt",
        width: int = 1920,
        height: int = 1080,
        fps: int = 25,
        vehicle_count: int = 60,
        weather: str = "sunny",
        tm_port: int = 8000,
    ) -> None:
        self.host = host
        self.port = port
        self.town = town
        self.width = width
        self.height = height
        self.fps = fps
        self.vehicle_count = vehicle_count
        self.weather_name = weather
        self.tm_port = tm_port

        self._carla = None
        self.client = None
        self.world = None
        self.tm = None
        self.camera = None
        self.camera_id = CCTV_PRESETS[0].id
        self.preset: CctvPreset = CCTV_PRESETS[0]
        self.vehicles: list[Any] = []
        self.plate_manager = PlateManager()
        self._frame_lock = threading.Lock()
        self._latest_bgr: np.ndarray | None = None
        self._frame_id = 0
        self._connected = False
        self.source_label = "simulated"
        self.map_name = ""
        self.error: str | None = "CARLA offline"
        self._wind_phase = 0.0
        self._base_transform = None
        self._image_queue_lock = threading.Lock()

    @property
    def connected(self) -> bool:
        return self._connected

    def connect(self) -> bool:
        try:
            import carla  # type: ignore
        except ImportError as exc:
            self.error = (
                "CARLA offline — Python package `carla` missing. "
                "Install the egg/wheel from your CARLA PythonAPI/carla/dist folder."
            )
            log.error("%s (%s)", self.error, exc)
            return False

        self._carla = carla
        try:
            self.client = carla.Client(self.host, self.port)
            self.client.set_timeout(20.0)
            version = self.client.get_server_version()
            log.info("Connected to CARLA server %s at %s:%s", version, self.host, self.port)
        except Exception as exc:  # noqa: BLE001
            self.error = f"CARLA offline — cannot reach {self.host}:{self.port} ({exc})"
            log.error(self.error)
            return False

        try:
            self.world = self._load_town()
            self._apply_sync()
            self._apply_weather(self.weather_name)
            self.tm = self.client.get_trafficmanager(self.tm_port)
            self.tm.set_synchronous_mode(True)
            self.tm.set_global_distance_to_leading_vehicle(3.0)
            self.tm.global_percentage_speed_difference(25.0)
            self.tm.set_hybrid_physics_mode(True)
            self.tm.set_respawn_dormant_vehicles(True)
            try:
                self.tm.set_boundaries_respawn_dormant_vehicles(20, 100)
            except Exception:  # noqa: BLE001
                pass

            self._spawn_traffic()
            self.set_camera(self.camera_id)
            # Warm a few ticks so the first JPEG is a real frame
            for _ in range(5):
                self.world.tick()
                time.sleep(0.01)

            self._connected = True
            self.source_label = "simulated"
            self.error = None
            log.info(
                "CARLA session ready map=%s vehicles=%s weather=%s",
                self.map_name,
                len(self.vehicles),
                self.weather_name,
            )
            return True
        except Exception as exc:  # noqa: BLE001
            self.error = f"CARLA offline — setup failed: {exc}"
            log.exception(self.error)
            self.destroy()
            return False

    def _apply_sync(self) -> None:
        assert self.world is not None
        settings = self.world.get_settings()
        settings.synchronous_mode = True
        settings.fixed_delta_seconds = 0.04  # 25 FPS locked
        settings.no_rendering_mode = False
        try:
            settings.substepping = True
            settings.max_substep_delta_time = 0.01
            settings.max_substeps = 10
        except Exception:  # noqa: BLE001
            pass
        self.world.apply_settings(settings)

    def _apply_weather(self, name: str) -> None:
        assert self.world is not None and self._carla is not None
        params = WEATHER_PRESETS.get(name, WEATHER_PRESETS["sunny"])
        self.weather_name = name if name in WEATHER_PRESETS else "sunny"
        w = self._carla.WeatherParameters(**params)
        self.world.set_weather(w)
        log.info("Weather set to %s", self.weather_name)

    def set_weather(self, name: str) -> None:
        if self.world and self._connected:
            self._apply_weather(name)

    def _load_town(self):
        assert self.client is not None
        available: list[str] = []
        try:
            available = list(self.client.get_available_maps())
        except Exception:  # noqa: BLE001
            pass
        log.info("Available maps: %s", available)

        candidates = [
            self.town,
            "Town10HD_Opt",
            "Town10HD",
            "Town03",
            "Town05",
            "Town01",
            "/Game/Carla/Maps/Town10HD_Opt",
            "/Game/Carla/Maps/Town10HD",
            "/Game/Carla/Maps/Town03",
        ]
        for name in candidates:
            # Match against available paths
            match = None
            for path in available:
                if name.split("/")[-1].lower() in path.lower():
                    match = path
                    break
            target = match or name
            try:
                world = self.client.load_world(target)
                self.map_name = world.get_map().name
                log.info("Loaded map %s", self.map_name)
                return world
            except Exception as exc:  # noqa: BLE001
                log.debug("load_world(%s) failed: %s", target, exc)
                continue

        world = self.client.get_world()
        self.map_name = world.get_map().name
        log.warning("Using currently loaded map %s", self.map_name)
        return world

    def _spawn_traffic(self) -> None:
        assert self.world is not None and self._carla is not None and self.tm is not None
        carla = self._carla
        bp_lib = self.world.get_blueprint_library()

        # Diverse stock types (no tuk-tuk in CARLA — honest)
        pools: list[Any] = []
        for filt in (
            "vehicle.tesla.*",
            "vehicle.audi.*",
            "vehicle.bmw.*",
            "vehicle.mercedes.*",
            "vehicle.toyota.*",
            "vehicle.nissan.*",
            "vehicle.ford.*",
            "vehicle.chevrolet.*",
            "vehicle.dodge.*",
            "vehicle.jeep.*",
            "vehicle.lincoln.*",
            "vehicle.mini.*",
            "vehicle.seat.*",
            "vehicle.volkswagen.*",
            "vehicle.carlamotors.*",
            "vehicle.bh.*",
            "vehicle.kawasaki.*",
            "vehicle.yamaha.*",
            "vehicle.harley-davidson.*",
            "vehicle.diamondback.*",
            "vehicle.gazelle.*",
        ):
            pools.extend(list(bp_lib.filter(filt)))
        if not pools:
            pools = list(bp_lib.filter("vehicle.*"))

        # Drop bikes slightly so roads stay car-heavy but keep some
        cars = [bp for bp in pools if int(bp.get_attribute("number_of_wheels").as_int()) >= 4]
        bikes = [bp for bp in pools if int(bp.get_attribute("number_of_wheels").as_int()) < 4]
        spawn_points = self.world.get_map().get_spawn_points()
        if not spawn_points:
            log.warning("No spawn points")
            return

        rng = random.Random(0xC4A1A)
        points = spawn_points[:]
        rng.shuffle(points)
        batch = []
        n = min(self.vehicle_count, len(points))
        for i in range(n):
            transform = points[i]
            if bikes and rng.random() < 0.12:
                bp = rng.choice(bikes)
            else:
                bp = rng.choice(cars if cars else pools)
            bp = bp_lib.find(bp.id)  # fresh copy
            if bp.has_attribute("color"):
                colors = bp.get_attribute("color").recommended_values
                if colors:
                    bp.set_attribute("color", rng.choice(colors))
            if bp.has_attribute("driver_id"):
                bp.set_attribute("driver_id", rng.choice(bp.get_attribute("driver_id").recommended_values))
            bp.set_attribute("role_name", "autopilot")
            batch.append(
                carla.command.SpawnActor(bp, transform).then(
                    carla.command.SetAutopilot(carla.command.FutureActor, True, self.tm.get_port())
                )
            )

        results = self.client.apply_batch_sync(batch, True)
        self.vehicles = []
        for r in results:
            if r.error:
                log.debug("Spawn skip: %s", r.error)
                continue
            actor = self.world.get_actor(r.actor_id)
            if not actor:
                continue
            self.vehicles.append(actor)
            try:
                self.tm.distance_to_leading_vehicle(actor, 3.0)
                self.tm.auto_lane_change(actor, True)
                self.tm.ignore_lights_percentage(actor, 0)
                self.tm.vehicle_percentage_speed_difference(actor, rng.uniform(-10.0, 30.0))
                self.tm.update_vehicle_lights(actor, True)
            except Exception:  # noqa: BLE001
                pass
        log.info("Spawned %s Traffic Manager vehicles", len(self.vehicles))
        # Visible simulation plates (RGB textures on attached meshes).
        try:
            self.plate_manager.attach_to_vehicles(self.world, carla, self.vehicles, front=True)
            log.info("Attached plates to %s vehicles", len(self.plate_manager.assignments))
        except Exception as exc:  # noqa: BLE001
            log.warning("Plate attach failed: %s", exc)

    def set_camera(self, camera_id: str) -> None:
        preset = get_preset(camera_id) or CCTV_PRESETS[0]
        self.preset = preset
        self.camera_id = preset.id
        if not self.world or not self._carla:
            return
        carla = self._carla

        if self.camera is not None:
            try:
                self.camera.stop()
                self.camera.destroy()
            except Exception:  # noqa: BLE001
                pass
            self.camera = None

        bp = self.world.get_blueprint_library().find("sensor.camera.rgb")
        bp.set_attribute("image_size_x", str(self.width))
        bp.set_attribute("image_size_y", str(self.height))
        bp.set_attribute("fov", str(preset.fov))
        bp.set_attribute("sensor_tick", "0.04")

        # Cinematic / CCTV realism attributes when present
        attrs = {
            "motion_blur_intensity": "0.3",
            "motion_blur_max_distortion": "0.35",
            "motion_blur_min_object_screen_size": "0.1",
            "lens_k": "-0.15",
            "lens_kcube": "0.02",
            "lens_circle_falloff": "3.0",
            "lens_circle_multiplier": "0.0",
            "chromatic_aberration_intensity": "0.25",
            "chromatic_aberration_offset": "0.4",
            "bloom_intensity": "0.35",
            "lens_flare_intensity": "0.15",
            "iso": "100",
            "gamma": "2.2",
            "shutter_speed": "50",
            "fstop": "5.6",
            "exposure_mode": "histogram",
            "exposure_compensation": "0.0",
        }
        for key, val in attrs.items():
            if bp.has_attribute(key):
                try:
                    bp.set_attribute(key, val)
                except Exception:  # noqa: BLE001
                    pass

        transform = self._resolve_pole_transform(preset)
        self._base_transform = transform
        self.camera = self.world.spawn_actor(bp, transform)
        self.camera.listen(self._on_image)
        log.info(
            "CCTV %s @ (%.1f,%.1f,%.1f) pitch=%.1f yaw=%.1f roll=0 fov=%.0f",
            preset.id,
            transform.location.x,
            transform.location.y,
            transform.location.z,
            transform.rotation.pitch,
            transform.rotation.yaw,
            preset.fov,
        )

    def _resolve_pole_transform(self, preset: CctvPreset):
        assert self.world is not None and self._carla is not None
        carla = self._carla
        loc = carla.Location(x=preset.x, y=preset.y, z=preset.z)
        # Prefer snapping near a real road spawn / junction for Town10HD
        try:
            spawns = self.world.get_map().get_spawn_points()
            if spawns:
                nearest = min(
                    spawns,
                    key=lambda t: (t.location.x - preset.x) ** 2 + (t.location.y - preset.y) ** 2,
                )
                # Offset beside the lane, look along road yaw
                yaw = nearest.rotation.yaw + preset.yaw_offset
                forward = nearest.get_forward_vector()
                right = nearest.get_right_vector()
                loc = carla.Location(
                    x=nearest.location.x + right.x * preset.lateral_m + forward.x * preset.along_m,
                    y=nearest.location.y + right.y * preset.lateral_m + forward.y * preset.along_m,
                    z=nearest.location.z + preset.height_hint,
                )
                try:
                    hit = self.world.ground_projection(loc, 50.0)
                    if hit is not None:
                        loc.z = hit.location.z + preset.height_hint
                except Exception:  # noqa: BLE001
                    pass
                rot = carla.Rotation(pitch=preset.pitch, yaw=yaw, roll=0.0)
                return carla.Transform(loc, rot)
        except Exception as exc:  # noqa: BLE001
            log.debug("spawn-based mount failed: %s", exc)

        try:
            hit = self.world.ground_projection(loc, 100.0)
            if hit is not None:
                loc.z = hit.location.z + preset.height_hint
        except Exception:  # noqa: BLE001
            loc.z = max(loc.z, preset.height_hint)
        rot = carla.Rotation(pitch=preset.pitch, yaw=preset.yaw, roll=0.0)
        return carla.Transform(loc, rot)

    def _on_image(self, image) -> None:
        array = np.frombuffer(image.raw_data, dtype=np.uint8)
        bgra = array.reshape((image.height, image.width, 4))
        bgr = np.ascontiguousarray(bgra[:, :, :3].copy())
        # Light film grain only — lens distortion already on sensor attrs
        noise = np.random.normal(0, 1.8, bgr.shape).astype(np.float32)
        bgr = np.clip(bgr.astype(np.float32) + noise, 0, 255).astype(np.uint8)
        with self._frame_lock:
            self._latest_bgr = bgr
            self._frame_id += 1

    def tick(self) -> None:
        if not (self.world and self._connected):
            return
        # Optional micro vibration < 0.03 deg — horizon stays level (roll locked 0)
        if self.camera is not None and self._base_transform is not None and self._carla is not None:
            self._wind_phase += 0.04
            amp = 0.025  # degrees
            pitch = self._base_transform.rotation.pitch + amp * math.sin(self._wind_phase * 0.7)
            yaw = self._base_transform.rotation.yaw + amp * math.cos(self._wind_phase * 0.5)
            loc = self._base_transform.location
            rot = self._carla.Rotation(pitch=pitch, yaw=yaw, roll=0.0)
            self.camera.set_transform(self._carla.Transform(loc, rot))
        self.world.tick()

    def get_frame(self) -> tuple[np.ndarray | None, int]:
        with self._frame_lock:
            if self._latest_bgr is None:
                return None, self._frame_id
            return self._latest_bgr.copy(), self._frame_id

    def project_vehicle_boxes(self) -> list[dict[str, Any]]:
        """Ground-truth 2D boxes by projecting CARLA actor bounding boxes into the camera image."""
        if not self.camera or not self.world or not self._carla:
            return []
        carla = self._carla
        try:
            from carla import ColorConverter  # type: ignore  # noqa: F401
        except Exception:  # noqa: BLE001
            pass

        # Build camera projection matrix from current transform + FOV
        transform = self.camera.get_transform()
        fov = float(self.camera.attributes.get("fov", "70"))
        w, h = self.width, self.height
        f = w / (2.0 * math.tan(math.radians(fov) * 0.5))
        K = np.array([[f, 0, w * 0.5], [0, f, h * 0.5], [0, 0, 1]], dtype=np.float64)

        # World to camera
        inv = np.array(transform.get_inverse_matrix())
        out: list[dict[str, Any]] = []
        for v in list(self.vehicles):
            try:
                if not v.is_alive:
                    continue
                bb = v.bounding_box
                verts = bb.get_world_vertices(v.get_transform())
                pts = []
                for vert in verts:
                    vec = inv @ np.array([vert.x, vert.y, vert.z, 1.0])
                    # CARLA camera looks along +X in UE; after inverse, depth is often x
                    if vec[0] <= 0.1:
                        continue
                    u = K[0, 0] * (vec[1] / vec[0]) + K[0, 2]
                    vpix = K[1, 1] * (-vec[2] / vec[0]) + K[1, 2]
                    pts.append((u, vpix))
                if len(pts) < 2:
                    continue
                xs = [p[0] for p in pts]
                ys = [p[1] for p in pts]
                x1, x2 = min(xs), max(xs)
                y1, y2 = min(ys), max(ys)
                if x2 < 0 or y2 < 0 or x1 > w or y1 > h:
                    continue
                x1 = max(0.0, min(float(w - 1), x1))
                x2 = max(0.0, min(float(w - 1), x2))
                y1 = max(0.0, min(float(h - 1), y1))
                y2 = max(0.0, min(float(h - 1), y2))
                vel = v.get_velocity()
                speed = math.sqrt(vel.x**2 + vel.y**2 + vel.z**2)
                out.append(
                    {
                        "actor_id": v.id,
                        "x": x1 / w,
                        "y": y1 / h,
                        "w": max(0.0, (x2 - x1) / w),
                        "h": max(0.0, (y2 - y1) / h),
                        "speed_mps": speed,
                        "type_id": v.type_id,
                    }
                )
            except Exception:  # noqa: BLE001
                continue
        return out

    def destroy(self) -> None:
        self._connected = False
        try:
            self.plate_manager.destroy()
        except Exception:  # noqa: BLE001
            pass
        if self.camera:
            try:
                self.camera.stop()
                self.camera.destroy()
            except Exception:  # noqa: BLE001
                pass
            self.camera = None
        for v in self.vehicles:
            try:
                if v.is_alive:
                    v.destroy()
            except Exception:  # noqa: BLE001
                pass
        self.vehicles = []
        if self.world:
            try:
                settings = self.world.get_settings()
                settings.synchronous_mode = False
                self.world.apply_settings(settings)
            except Exception:  # noqa: BLE001
                pass
        if self.error is None:
            self.error = "CARLA offline"
