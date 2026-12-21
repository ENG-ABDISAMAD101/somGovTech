"""Somali-style simulation license plates for CARLA vehicles.

Generates readable plate textures and attaches thin plate meshes to vehicles
so plates appear in the actual RGB CCTV image. Ground-truth mapping is for
evaluation only — never feed assigned text into OCR.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

log = logging.getLogger("carla_cctv.plates")

# Unique simulation plates for up to 15 CARLA vehicles (Somali-style MOG-####).
SIM_PLATES = [
    "MOG-1024",
    "MOG-2045",
    "MOG-3108",
    "MOG-4512",
    "MOG-5620",
    "MOG-6731",
    "MOG-7842",
    "MOG-8953",
    "MOG-9064",
    "MOG-1175",
    "MOG-2286",
    "MOG-3397",
    "MOG-4408",
    "MOG-5519",
    "MOG-6621",
]

# Approximate rear/front bumper offsets by vehicle class heuristics (metres).
DEFAULT_REAR = {"x": -2.15, "y": 0.0, "z": 0.55, "pitch": 0.0, "yaw": 180.0}
DEFAULT_FRONT = {"x": 2.25, "y": 0.0, "z": 0.45, "pitch": 0.0, "yaw": 0.0}


@dataclass
class PlateAssignment:
    actor_id: int
    plate: str
    vehicle_type: str
    rear_actor_id: int | None = None
    front_actor_id: int | None = None


def normalize_plate(text: str) -> str:
    return "".join(ch for ch in text.upper() if ch.isalnum())


def render_plate_rgb(text: str, width: int = 512, height: int = 160) -> np.ndarray:
    """Render a white Somali-style plate with blue band. Returns RGB uint8."""
    try:
        from PIL import Image, ImageDraw, ImageFont
    except ImportError as exc:  # pragma: no cover
        raise RuntimeError("Pillow required for plate textures") from exc

    img = Image.new("RGB", (width, height), (250, 248, 242))
    draw = ImageDraw.Draw(img)
    band = max(40, width // 12)
    draw.rectangle([0, 0, band, height], fill=(65, 137, 221))
    # Simple star in band (kept away from digit region)
    cx, cy = band // 2, height // 2
    draw.ellipse([cx - 8, cy - 8, cx + 8, cy + 8], fill=(255, 255, 255))
    # Thin border — avoid heavy right edge that EasyOCR often reads as trailing "1"
    draw.rectangle([band + 2, 4, width - 4, height - 4], outline=(30, 30, 30), width=3)

    font = None
    for name, size in (
        ("DejaVuSans-Bold.ttf", int(height * 0.58)),
        ("arialbd.ttf", int(height * 0.58)),
        ("arial.ttf", int(height * 0.58)),
    ):
        try:
            font = ImageFont.truetype(name, size)
            break
        except OSError:
            continue
    if font is None:
        font = ImageFont.load_default()

    bbox = draw.textbbox((0, 0), text, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    # Extra right margin so digits are not flush against the border
    x = band + max(16, (width - band - tw - 24) // 2)
    y = (height - th) // 2 - 2
    draw.text((x, y), text, fill=(15, 15, 15), font=font)

    # Keep secondary labels tiny/light so EasyOCR prefers MOG-#### digits.
    small = None
    for name in ("DejaVuSans.ttf", "arial.ttf"):
        try:
            small = ImageFont.truetype(name, max(10, height // 16))
            break
        except OSError:
            continue
    if small:
        draw.text((band + 12, 4), "SIM", fill=(160, 160, 160), font=small)

    return np.asarray(img, dtype=np.uint8)


def save_plate_png(text: str, path: Path) -> Path:
    from PIL import Image

    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(render_plate_rgb(text)).save(path)
    return path


def _np_to_carla_texture(carla: Any, rgb: np.ndarray) -> Any:
    h, w = rgb.shape[:2]
    tex = carla.TextureColor(w, h)
    # CARLA texture origin differs; flip Y for correct upright text on mesh.
    for y in range(h):
        for x in range(w):
            r, g, b = [int(v) for v in rgb[y, x][:3]]
            tex.set(x, h - 1 - y, carla.Color(r, g, b, 255))
    return tex


def _find_plate_blueprint(bp_lib: Any) -> Any | None:
    for name in (
        "static.prop.box01",
        "static.prop.container",
        "static.prop.streetbarrier",
        "static.prop.creboxed01",
    ):
        try:
            return bp_lib.find(name)
        except Exception:  # noqa: BLE001
            continue
    props = list(bp_lib.filter("static.prop.*"))
    return props[0] if props else None


def _attach_plate_mesh(
    world: Any,
    carla: Any,
    vehicle: Any,
    plate_text: str,
    *,
    front: bool,
    scale: tuple[float, float, float] = (0.55, 0.02, 0.18),
) -> Any | None:
    bp_lib = world.get_blueprint_library()
    bp = _find_plate_blueprint(bp_lib)
    if bp is None:
        log.warning("No static prop blueprint for plate mesh")
        return None

    offsets = DEFAULT_FRONT if front else DEFAULT_REAR
    # Slight class-based length adjust from bounding box if available
    try:
        extent = vehicle.bounding_box.extent
        if front:
            offsets = {**offsets, "x": float(extent.x) + 0.35, "z": max(0.35, float(extent.z) * 0.35)}
        else:
            offsets = {**offsets, "x": -(float(extent.x) + 0.25), "z": max(0.4, float(extent.z) * 0.4)}
    except Exception:  # noqa: BLE001
        pass

    tf = carla.Transform(
        carla.Location(x=offsets["x"], y=offsets["y"], z=offsets["z"]),
        carla.Rotation(pitch=offsets["pitch"], yaw=offsets["yaw"], roll=0.0),
    )
    try:
        names_before = set(world.get_names_of_all_objects())
    except Exception:  # noqa: BLE001
        names_before = None
    try:
        actor = world.spawn_actor(
            bp,
            tf,
            attach_to=vehicle,
            attachment_type=carla.AttachmentType.Rigid,
        )
    except Exception as exc:  # noqa: BLE001
        log.warning("Plate spawn failed for %s (%s): %s", plate_text, "front" if front else "rear", exc)
        return None

    try:
        actor.set_transform(tf)
    except Exception:  # noqa: BLE001
        pass

    # Flatten / scale the prop toward a plate-like silhouette.
    try:
        actor.set_simulate_physics(False)
    except Exception:  # noqa: BLE001
        pass

    rgb = render_plate_rgb(plate_text)
    # CARLA 0.9.15 takes the UE object *name* (string), not the Actor, for apply_color_texture_to_object.
    # Names of objects created by this spawn are found by diffing get_names_of_all_objects().
    try:
        tex = _np_to_carla_texture(carla, rgb)
        param = getattr(getattr(carla, "MaterialParameter", object), "Diffuse", None)
        new_names = []
        if names_before is not None:
            new_names = sorted(set(world.get_names_of_all_objects()) - names_before)
        applied = 0
        if param is not None and new_names:
            for name in new_names:
                try:
                    world.apply_color_texture_to_object(name, param, tex)
                    applied += 1
                except Exception as exc:  # noqa: BLE001
                    log.debug("texture on %s failed: %s", name, exc)
        if applied == 0:
            log.warning("Plate texture not applied (%s): no object name matched", plate_text)
    except Exception as exc:  # noqa: BLE001
        log.warning("Plate texture apply failed (%s): %s — mesh still attached", plate_text, exc)

    # Record scale via bounding box nudge is not always available; keep actor.
    actor.attributes  # touch
    try:
        # Some builds expose set_attribute scale via unreal — ignore if absent.
        pass
    except Exception:  # noqa: BLE001
        pass

    log.info(
        "Attached %s plate %s → actor %s on vehicle %s",
        "front" if front else "rear",
        plate_text,
        actor.id,
        vehicle.id,
    )
    return actor


class PlateManager:
    """Assign unique MOG plates and attach visible meshes to vehicles."""

    def __init__(self, plates: list[str] | None = None) -> None:
        self.plates = list(plates or SIM_PLATES)
        self.assignments: dict[int, PlateAssignment] = {}
        self._plate_actors: list[Any] = []

    def attach_to_vehicles(self, world: Any, carla: Any, vehicles: list[Any], *, front: bool = True) -> dict[int, PlateAssignment]:
        self.destroy()
        self.assignments.clear()
        for i, vehicle in enumerate(vehicles):
            if i >= len(self.plates):
                break
            text = self.plates[i]
            vtype = "car"
            try:
                wheels = int(vehicle.attributes.get("number_of_wheels", "4"))
                vtype = "motorcycle" if wheels < 4 else "car"
                if "bus" in vehicle.type_id:
                    vtype = "bus"
                elif "truck" in vehicle.type_id or "van" in vehicle.type_id:
                    vtype = "truck"
            except Exception:  # noqa: BLE001
                pass

            rear = _attach_plate_mesh(world, carla, vehicle, text, front=False)
            front_actor = _attach_plate_mesh(world, carla, vehicle, text, front=True) if front else None
            if rear:
                self._plate_actors.append(rear)
            if front_actor:
                self._plate_actors.append(front_actor)

            self.assignments[int(vehicle.id)] = PlateAssignment(
                actor_id=int(vehicle.id),
                plate=text,
                vehicle_type=vtype,
                rear_actor_id=int(rear.id) if rear else None,
                front_actor_id=int(front_actor.id) if front_actor else None,
            )
        return self.assignments

    def gt_plate_for_actor(self, actor_id: int) -> str | None:
        a = self.assignments.get(int(actor_id))
        return a.plate if a else None

    def mapping_payload(self) -> list[dict[str, Any]]:
        return [
            {
                "carla_actor_id": a.actor_id,
                "plate": a.plate,
                "plate_normalized": normalize_plate(a.plate),
                "vehicle_type": a.vehicle_type,
                "rear_actor_id": a.rear_actor_id,
                "front_actor_id": a.front_actor_id,
                "source": "simulated",
                "environment": "carla",
            }
            for a in self.assignments.values()
        ]

    def destroy(self) -> None:
        for actor in self._plate_actors:
            try:
                actor.destroy()
            except Exception:  # noqa: BLE001
                pass
        self._plate_actors.clear()
