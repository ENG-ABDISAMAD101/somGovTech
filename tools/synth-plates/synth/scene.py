"""Procedural vehicle scene composition (drawn shapes only; no external assets)."""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np
from PIL import Image, ImageDraw

from .geometry import (
    apply_h,
    homography,
    plate_quad,
    points_bbox,
    rect_corners,
    rotation_about,
    scaling,
    warp,
)
from .plate_render import PlateRender
from .spec import CategorySpec

Shape = tuple  # ('rect', x0, y0, x1, y1, key) | ('poly', pts, key) | ('ell', cx, cy, rx, ry, key)

# Vehicle layouts in "u" units (1 u = width of an 800 px plate canvas), origin at the plate centre, y down.
LAYOUTS: dict[str, dict] = {
    "car": {
        "ground": 1.05,
        "shapes": [
            ("rect", -1.9, -0.7, 1.9, 0.78, "body"),
            ("poly", [(-1.55, -1.6), (1.55, -1.6), (1.75, -0.7), (-1.75, -0.7)], "body"),
            ("poly", [(-1.35, -1.5), (1.35, -1.5), (1.5, -0.8), (-1.5, -0.8)], "glass"),
            ("rect", -1.88, -0.55, -1.45, -0.2, "light"),
            ("rect", 1.45, -0.55, 1.88, -0.2, "light"),
            ("rect", -1.9, 0.45, 1.9, 0.78, "dark"),
            ("rect", -1.65, 0.7, -1.05, 1.05, "dark"),
            ("rect", 1.05, 0.7, 1.65, 1.05, "dark"),
        ],
    },
    "motorcycle": {
        "ground": 1.25,
        "shapes": [
            ("ell", 0, 0.7, 0.14, 0.55, "dark"),
            ("poly", [(-0.45, -2.0), (0.45, -2.0), (0.55, -1.1), (-0.55, -1.1)], "accent"),
            ("ell", 0, -2.25, 0.2, 0.22, "dark"),
            ("poly", [(-0.35, -1.1), (0.35, -1.1), (0.5, -0.55), (-0.5, -0.55)], "body"),
            ("rect", -0.12, -0.55, 0.12, -0.38, "light"),
            ("poly", [(-0.3, -0.35), (0.3, -0.35), (0.38, 0.3), (-0.38, 0.3)], "dark"),
        ],
    },
    "bajaj": {
        "ground": 1.0,
        "shapes": [
            ("poly", [(-0.95, -1.8), (0.95, -1.8), (1.0, -0.1), (-1.0, -0.1)], "accent"),
            ("rect", -0.6, -1.5, 0.6, -0.6, "glass"),
            ("rect", -1.0, -0.1, 1.0, 0.6, "body"),
            ("rect", -0.95, 0.0, -0.8, 0.2, "light"),
            ("rect", 0.8, 0.0, 0.95, 0.2, "light"),
            ("rect", -1.05, 0.45, -0.7, 1.0, "dark"),
            ("rect", 0.7, 0.45, 1.05, 1.0, "dark"),
        ],
    },
    "commercial": {
        "ground": 1.2,
        "shapes": [
            ("rect", -1.9, -3.0, 1.9, 0.15, "body"),
            ("rect", -0.02, -3.0, 0.02, 0.15, "dark"),
            ("rect", -1.95, 0.15, 1.95, 0.6, "dark"),
            ("rect", -1.85, -0.4, -1.55, -0.1, "light"),
            ("rect", 1.55, -0.4, 1.85, -0.1, "light"),
            ("rect", -1.6, 0.55, -0.9, 1.2, "dark"),
            ("rect", 0.9, 0.55, 1.6, 1.2, "dark"),
        ],
    },
    "government": {
        "ground": 1.1,
        "shapes": [
            ("rect", -1.9, -1.9, 1.9, 0.78, "body"),
            ("rect", -1.5, -1.75, 1.5, -0.85, "glass"),
            ("rect", -1.88, -0.6, -1.5, -0.25, "light"),
            ("rect", 1.5, -0.6, 1.88, -0.25, "light"),
            ("rect", -1.9, 0.45, 1.9, 0.78, "dark"),
            ("rect", -1.65, 0.7, -1.05, 1.1, "dark"),
            ("rect", 1.05, 0.7, 1.65, 1.1, "dark"),
        ],
    },
    "other": {
        "ground": 1.1,
        "shapes": [
            ("rect", -1.8, -2.0, 1.8, 0.78, "body"),
            ("rect", -1.4, -1.8, 1.4, -0.9, "glass"),
            ("rect", -1.8, -0.95, 1.8, -0.8, "accent"),
            ("rect", -1.78, -0.6, -1.45, -0.25, "light"),
            ("rect", 1.45, -0.6, 1.78, -0.25, "light"),
            ("rect", -1.8, 0.45, 1.8, 0.78, "dark"),
            ("rect", -1.6, 0.7, -1.0, 1.1, "dark"),
            ("rect", 1.0, 0.7, 1.6, 1.1, "dark"),
        ],
    },
}

BODY_COLOURS = [(205, 205, 210), (40, 62, 112), (150, 34, 34), (60, 104, 72), (226, 226, 220), (92, 92, 98), (170, 140, 60)]
ACCENT_COLOURS = [(230, 190, 40), (200, 60, 40), (40, 120, 200)]


@dataclass
class SceneResult:
    image: Image.Image
    plate_quad: np.ndarray
    ocr_quad: np.ndarray
    strip_quad: np.ndarray
    vehicle_box: tuple[float, float, float, float]
    h_total: np.ndarray
    info: dict = field(default_factory=dict)


def _shape_points(shape: Shape) -> list[tuple[float, float]]:
    kind = shape[0]
    if kind == "rect":
        _, x0, y0, x1, y1, _k = shape
        return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
    if kind == "poly":
        return list(shape[1])
    _, cx, cy, rx, ry, _k = shape
    return [(cx + rx * math.cos(t), cy + ry * math.sin(t)) for t in np.linspace(0, 2 * math.pi, 16, endpoint=False)]


def _background(draw: ImageDraw.ImageDraw, w: int, h: int, night: bool, rng: np.random.Generator) -> tuple[int, int, int]:
    horizon = int(h * 0.42)
    top, bot = ((8, 10, 24), (30, 34, 56)) if night else ((130, 176, 224), (214, 228, 238))
    for y in range(horizon):
        t = y / max(1, horizon - 1)
        draw.line([(0, y), (w, y)], fill=tuple(int(top[i] + (bot[i] - top[i]) * t) for i in range(3)))
    x = 0
    while x < w:
        bw = int(rng.integers(40, 120))
        bh = int(rng.integers(20, 150))
        shade = int(rng.integers(55, 110)) if not night else int(rng.integers(14, 34))
        draw.rectangle((x, horizon - bh, x + bw, horizon), fill=(shade, shade, shade + 6))
        if night:
            for wy in range(horizon - bh + 6, horizon - 4, 14):
                for wx in range(x + 5, x + bw - 5, 12):
                    if rng.random() < 0.18:
                        draw.rectangle((wx, wy, wx + 4, wy + 6), fill=(220, 190, 90))
        x += bw + int(rng.integers(0, 12))
    road = (22, 22, 28) if night else (96, 96, 102)
    draw.rectangle((0, horizon, w, h), fill=road)
    lane = (70, 70, 74) if night else (230, 230, 225)
    for i in (-2, 0, 2):
        x0 = w / 2 + i * w * 0.27
        vx = w / 2 + (x0 - w / 2) * 0.06
        draw.polygon([(vx - 1, horizon), (vx + 1, horizon), (x0 + 6, h), (x0 - 6, h)], fill=lane)
    return road


def render_scene(spec: CategorySpec, plate: PlateRender, p: dict, rng: np.random.Generator) -> SceneResult:
    """Compose a vehicle + plate scene. `p` carries the sampled geometry/lighting parameters (all recorded by the caller)."""
    W, H = p["image_size"]
    night = p["time_of_day"] == "night"
    layout = LAYOUTS[spec.name]
    pts = [pt for s in layout["shapes"] for pt in _shape_points(s)]
    minx, miny, maxx, maxy = points_bbox(np.array(pts))
    cw, ch = spec.canvas
    pw = float(p["plate_width_px"])
    floor = float(p["plate_width_floor"])
    for _ in range(40):  # shrink until the vehicle is not wider than the frame (never below the DEMO-strip floor)
        u = pw / cw * 800.0
        if (maxx - minx) * u <= W - 24 or pw * 0.92 < floor:
            break
        pw *= 0.92
    k = pw / cw
    u = k * 800.0
    ph = ch * k
    cx = 12 - minx * u + (W - 24 - (maxx - minx) * u) * float(p["x_frac"])
    cy_lo = 8 - miny * u
    cy_hi = H - 8 - maxy * u
    if cy_lo > cy_hi:  # tall vehicle: keep it grounded at the frame bottom and let the top run out of frame
        cy = cy_hi
    else:
        cy = cy_lo + (cy_hi - cy_lo) * (0.35 + 0.65 * float(p["y_frac"]))

    img = Image.new("RGB", (W, H))
    d = ImageDraw.Draw(img)
    road = _background(d, W, H, night, rng)
    body = BODY_COLOURS[int(p["body_idx"]) % len(BODY_COLOURS)]
    accent = ACCENT_COLOURS[int(p["accent_idx"]) % len(ACCENT_COLOURS)]
    cols = {
        "body": body,
        "accent": accent,
        "glass": (30, 38, 52) if not night else (8, 10, 16),
        "dark": (22, 22, 24),
        "light": (200, 30, 30) if not night else (255, 60, 40),
    }
    ground_y = cy + layout["ground"] * u
    shadow = tuple(max(0, c - 28) for c in road)
    d.ellipse((cx + minx * u, ground_y - 0.1 * u, cx + maxx * u, ground_y + 0.12 * u), fill=shadow)
    vpts: list[tuple[float, float]] = []
    for s in layout["shapes"]:
        sp = [(cx + x * u, cy + y * u) for x, y in _shape_points(s)]
        vpts += sp
        key = s[-1]
        if s[0] == "ell":
            _, ex, ey, rx, ry, _k = s
            d.ellipse((cx + (ex - rx) * u, cy + (ey - ry) * u, cx + (ex + rx) * u, cy + (ey + ry) * u), fill=cols[key])
        elif s[0] == "rect":
            d.rectangle((sp[0][0], sp[0][1], sp[2][0], sp[2][1]), fill=cols[key])
        else:
            d.polygon(sp, fill=cols[key])

    quad, shift = plate_quad(cx, cy, pw, ph, float(p["yaw_deg"]), float(p["pitch_deg"]), float(p["roll_deg"]))
    h_plate = homography(rect_corners(cw, ch), quad)
    f = min(1.0, 2.0 * k)
    small = plate.image.resize((max(2, round(cw * f)), max(2, round(ch * f))), Image.Resampling.LANCZOS) if f < 1.0 else plate.image
    s = small.size[0] / cw
    warped = warp(small, h_plate @ scaling(1.0 / s), (W, H), Image.Resampling.BICUBIC)
    rgba = img.convert("RGBA")
    rgba.alpha_composite(warped)
    img = rgba.convert("RGB")

    rot = float(p["scene_rot_deg"])
    h_rot = rotation_about(rot, W / 2, H / 2)
    if abs(rot) > 1e-9:
        img = warp(img, h_rot, (W, H), Image.Resampling.BICUBIC, fill=road)
    h_total = h_rot @ h_plate
    vbox = points_bbox(apply_h(h_rot, np.array(vpts)))
    ox0, oy0, ox1, oy1 = spec.ocr_box
    sx0, sy0, sx1, sy1 = spec.strip_box
    return SceneResult(
        image=img,
        plate_quad=apply_h(h_total, rect_corners(cw, ch)),
        ocr_quad=apply_h(h_total, np.array([[ox0, oy0], [ox1, oy0], [ox1, oy1], [ox0, oy1]], dtype=np.float64)),
        strip_quad=apply_h(h_total, np.array([[sx0, sy0], [sx1, sy0], [sx1, sy1], [sx0, sy1]], dtype=np.float64)),
        vehicle_box=vbox,
        h_total=h_total,
        info={"plate_px_width": pw, "corner_shift_frac": shift, "ground_y": ground_y, "vehicle_rgb": list(body), "accent_rgb": list(accent), "road_rgb": list(road)},
    )
