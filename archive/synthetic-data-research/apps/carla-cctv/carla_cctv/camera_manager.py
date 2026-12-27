"""Configurable CARLA RGB CCTV camera manager (Phase 2).

Attaches to an existing CARLA 0.9.15 server. Does not reinstall CARLA,
reload maps, or respawn traffic unless explicitly requested.

feed_type / source is always `simulated` for Unreal RGB frames.
"""

from __future__ import annotations

import logging
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import numpy as np

log = logging.getLogger("carla_cctv.camera_manager")

# SOMGOV rule: CARLA Unreal pixels are simulated, never fake-labelled live.
FEED_TYPE = "simulated"


@dataclass
class CameraConfig:
    camera_id: str = "cam-cctv-01"
    width: int = 1280
    height: int = 720
    fov: float = 90.0
    # Absolute world mount (used when attach_to_vehicle is False)
    x: float = 0.0
    y: float = 0.0
    z: float = 6.5
    pitch: float = -18.0
    yaw: float = 0.0
    roll: float = 0.0
    sensor_tick: float = 0.0  # 0 = every simulation tick
    mount_height_m: float = 6.5


@dataclass
class CapturedFrame:
    camera_id: str
    frame_id: int
    timestamp: str
    bgr: np.ndarray
    source: str = FEED_TYPE
    width: int = 0
    height: int = 0

    def __post_init__(self) -> None:
        if self.bgr is not None:
            self.height, self.width = int(self.bgr.shape[0]), int(self.bgr.shape[1])


@dataclass
class CameraManager:
    """One RGB CCTV sensor → in-memory latest frame (+ optional evidence save)."""

    host: str = "127.0.0.1"
    port: int = 2000
    config: CameraConfig = field(default_factory=CameraConfig)
    timeout_s: float = 20.0

    _carla: Any = field(default=None, init=False, repr=False)
    client: Any = field(default=None, init=False, repr=False)
    world: Any = field(default=None, init=False, repr=False)
    camera: Any = field(default=None, init=False, repr=False)
    map_name: str = field(default="", init=False)
    server_version: str = field(default="", init=False)
    client_version: str = field(default="", init=False)
    error: str | None = field(default="not connected", init=False)

    _lock: threading.Lock = field(default_factory=threading.Lock, init=False, repr=False)
    _latest: CapturedFrame | None = field(default=None, init=False, repr=False)
    _frame_id: int = field(default=0, init=False)
    _connected: bool = field(default=False, init=False)
    _listeners: list[Callable[[CapturedFrame], None]] = field(default_factory=list, init=False, repr=False)

    @property
    def connected(self) -> bool:
        return self._connected and self.camera is not None

    def connect(self, load_map: bool = False, map_name: str | None = None) -> bool:
        """Connect to existing CARLA RPC. By default keep the already-loaded map."""
        try:
            import carla  # type: ignore
        except ImportError as exc:
            self.error = f"carla package missing: {exc}"
            log.error(self.error)
            return False

        self._carla = carla
        try:
            self.client = carla.Client(self.host, self.port)
            self.client.set_timeout(self.timeout_s)
            self.server_version = str(self.client.get_server_version())
            self.client_version = str(self.client.get_client_version())
            log.info(
                "CARLA connect server=%s client=%s @ %s:%s",
                self.server_version,
                self.client_version,
                self.host,
                self.port,
            )
        except Exception as exc:  # noqa: BLE001
            self.error = f"cannot reach {self.host}:{self.port}: {exc}"
            log.error(self.error)
            return False

        try:
            if load_map and map_name:
                self.world = self.client.load_world(map_name)
            else:
                self.world = self.client.get_world()
            self.map_name = self.world.get_map().name
            self.error = None
            self._connected = True
            log.info("Using map %s", self.map_name)
            return True
        except Exception as exc:  # noqa: BLE001
            self.error = f"world failed: {exc}"
            log.exception(self.error)
            self._connected = False
            return False

    def add_frame_listener(self, cb: Callable[[CapturedFrame], None]) -> None:
        self._listeners.append(cb)

    def spawn_camera(self, config: CameraConfig | None = None) -> bool:
        """Spawn / replace the single RGB CCTV sensor."""
        if not self.world or not self._carla:
            self.error = "not connected"
            return False
        if config is not None:
            self.config = config

        carla = self._carla
        self.destroy_camera()

        bp = self.world.get_blueprint_library().find("sensor.camera.rgb")
        bp.set_attribute("image_size_x", str(self.config.width))
        bp.set_attribute("image_size_y", str(self.config.height))
        bp.set_attribute("fov", str(self.config.fov))
        if self.config.sensor_tick > 0:
            bp.set_attribute("sensor_tick", str(self.config.sensor_tick))

        # Prefer a spawn-point-relative pole mount so the camera sees traffic
        transform = self._resolve_transform()
        self.camera = self.world.spawn_actor(bp, transform)
        self.camera.listen(self._on_image)
        log.info(
            "RGB CCTV %s %sx%s fov=%.0f @ (%.1f,%.1f,%.1f) pitch=%.1f yaw=%.1f source=%s",
            self.config.camera_id,
            self.config.width,
            self.config.height,
            self.config.fov,
            transform.location.x,
            transform.location.y,
            transform.location.z,
            transform.rotation.pitch,
            transform.rotation.yaw,
            FEED_TYPE,
        )
        return True

    def _resolve_transform(self):
        assert self.world is not None and self._carla is not None
        carla = self._carla
        cfg = self.config
        try:
            spawns = self.world.get_map().get_spawn_points()
            if spawns:
                # Use first spawn as junction proxy; offset upward looking along road
                base = spawns[0]
                yaw = base.rotation.yaw
                forward = base.get_forward_vector()
                loc = carla.Location(
                    x=base.location.x - forward.x * 12.0,
                    y=base.location.y - forward.y * 12.0,
                    z=base.location.z + cfg.mount_height_m,
                )
                try:
                    hit = self.world.ground_projection(loc, 50.0)
                    if hit is not None:
                        loc.z = hit.location.z + cfg.mount_height_m
                except Exception:  # noqa: BLE001
                    pass
                rot = carla.Rotation(pitch=cfg.pitch, yaw=yaw, roll=0.0)
                return carla.Transform(loc, rot)
        except Exception as exc:  # noqa: BLE001
            log.debug("spawn mount failed: %s", exc)

        loc = carla.Location(x=cfg.x, y=cfg.y, z=cfg.z)
        rot = carla.Rotation(pitch=cfg.pitch, yaw=cfg.yaw, roll=0.0)
        return carla.Transform(loc, rot)

    def _on_image(self, image) -> None:
        array = np.frombuffer(image.raw_data, dtype=np.uint8)
        bgra = array.reshape((image.height, image.width, 4))
        bgr = np.ascontiguousarray(bgra[:, :, :3].copy())
        self._frame_id += 1
        frame = CapturedFrame(
            camera_id=self.config.camera_id,
            frame_id=self._frame_id,
            timestamp=datetime.now(timezone.utc).isoformat(),
            bgr=bgr,
            source=FEED_TYPE,
        )
        with self._lock:
            self._latest = frame
        for cb in self._listeners:
            try:
                cb(frame)
            except Exception as exc:  # noqa: BLE001
                log.debug("listener error: %s", exc)

    def tick(self, n: int = 1) -> None:
        """Advance sync or async world so the sensor fires."""
        if not self.world:
            return
        settings = self.world.get_settings()
        for _ in range(max(1, n)):
            if settings.synchronous_mode:
                self.world.tick()
            else:
                self.world.wait_for_tick(seconds=2.0)

    def get_latest(self) -> CapturedFrame | None:
        with self._lock:
            return self._latest

    def wait_for_frame(self, timeout_s: float = 15.0) -> CapturedFrame | None:
        deadline = time.time() + timeout_s
        last_id = -1
        with self._lock:
            if self._latest is not None:
                last_id = self._latest.frame_id
        while time.time() < deadline:
            self.tick(1)
            with self._lock:
                cur = self._latest
            if cur is not None and cur.frame_id != last_id:
                return cur
            time.sleep(0.05)
        return self.get_latest()

    def save_evidence(self, path: str | Path, frame: CapturedFrame | None = None) -> Path | None:
        """Save one evidence frame only (not every tick)."""
        frame = frame or self.get_latest()
        if frame is None:
            return None
        out = Path(path)
        out.parent.mkdir(parents=True, exist_ok=True)
        try:
            import cv2

            ok = cv2.imwrite(str(out), frame.bgr)
            if not ok:
                raise RuntimeError("cv2.imwrite failed")
        except Exception:
            # Fallback without OpenCV: write raw PPM then note path
            ppm = out.with_suffix(".ppm")
            h, w = frame.bgr.shape[:2]
            rgb = frame.bgr[:, :, ::-1]
            with open(ppm, "wb") as f:
                f.write(f"P6\n{w} {h}\n255\n".encode("ascii"))
                f.write(np.ascontiguousarray(rgb).tobytes())
            return ppm
        return out

    def status(self) -> dict[str, Any]:
        latest = self.get_latest()
        return {
            "connected": self.connected,
            "camera_id": self.config.camera_id,
            "source": FEED_TYPE,
            "host": self.host,
            "port": self.port,
            "map": self.map_name,
            "server_version": self.server_version,
            "client_version": self.client_version,
            "resolution": [self.config.width, self.config.height],
            "fov": self.config.fov,
            "frame_id": latest.frame_id if latest else 0,
            "last_timestamp": latest.timestamp if latest else None,
            "error": self.error,
        }

    def destroy_camera(self) -> None:
        if self.camera is not None:
            try:
                self.camera.stop()
                self.camera.destroy()
            except Exception:  # noqa: BLE001
                pass
            self.camera = None

    def close(self) -> None:
        self.destroy_camera()
        self._connected = False
        if self.error is None:
            self.error = "closed"
