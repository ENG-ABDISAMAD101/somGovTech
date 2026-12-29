"""Seeded parameter sampling and photometric/degradation operations (Pillow + NumPy only)."""

from __future__ import annotations

import io
import math
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from .scene import SceneResult
from .spec import STRIP_CAP_PX, CategorySpec

JPEG_COMMENT = b"SYNTHETIC-DEMO: fictional plate, not government-issued"


def _u(rng: np.random.Generator, rng_range: list[float]) -> float:
    lo, hi = rng_range
    return float(lo) if lo == hi else float(rng.uniform(lo, hi))


def min_plate_width(spec: CategorySpec, min_text_height_px: float) -> float:
    """Narrowest plate (px) at which DEMO glyphs reach `min_text_height_px` in a fronto-parallel view (10% + foreshortening margin)."""
    return math.ceil(1.1 * min_text_height_px * spec.canvas[0] / (STRIP_CAP_PX * 0.93))


def sample_params(profile: dict[str, Any], spec: CategorySpec, thresholds: dict[str, Any], rng: np.random.Generator, image_size: tuple[int, int]) -> dict[str, Any]:
    """Draw every random parameter up front, in a fixed order, so a (seed, sample, attempt) triple is reproducible."""
    tod = profile["time_of_day"]
    if tod == "random":
        tod = "night" if rng.random() < 0.5 else "day"
    floor = min_plate_width(spec, thresholds["min_demo_text_height_px"])
    scale = spec.canvas[0] / 800.0  # profile widths refer to an 800 px-wide reference plate so vehicles keep realistic proportions
    width = _u(rng, profile["plate_width_px"]) * scale
    p: dict[str, Any] = {
        "image_size": list(image_size),
        "time_of_day": tod,
        "plate_width_px": max(width, floor),
        "plate_width_clamped": width < floor,
        "plate_width_floor": floor,
        "x_frac": float(rng.uniform(0, 1)),
        "y_frac": float(rng.uniform(0, 1)),
        "yaw_deg": _u(rng, profile["yaw_deg"]),
        "pitch_deg": _u(rng, profile["pitch_deg"]),
        "roll_deg": _u(rng, profile["roll_deg"]),
        "scene_rot_deg": _u(rng, profile["scene_rot_deg"]),
        "body_idx": int(rng.integers(0, 7)),
        "accent_idx": int(rng.integers(0, 3)),
    }
    b = _u(rng, profile["brightness"])
    c = _u(rng, profile["contrast"])
    p["brightness"], p["contrast"] = b, c
    p["shadow"] = None
    if rng.random() < profile["shadow_p"]:
        p["shadow"] = {
            "theta_deg": float(rng.uniform(0, 180)),
            "opacity": _u(rng, profile["shadow_opacity"]),
            "cover": min(0.35, _u(rng, profile["shadow_cover"])),
        }
    p["motion_blur"] = None
    if rng.random() < profile["motion_blur_p"]:
        n = int(round(_u(rng, profile["motion_blur_len"])))
        if n >= 2:
            p["motion_blur"] = {"len": n, "angle_deg": _u(rng, profile["motion_blur_angle"])}
    p["downscale_plate_w"] = None
    if rng.random() < profile["downscale_p"]:
        tw = _u(rng, profile["downscale_plate_w"]) * scale
        p["downscale_plate_w"] = max(tw, floor)
    p["noise_sigma"] = _u(rng, profile["noise_sigma"])
    p["jpeg_quality"] = int(round(_u(rng, profile["jpeg_quality"])))
    p["occlusion"] = None
    if rng.random() < profile["occlusion_p"]:
        p["occlusion"] = {"cover": _u(rng, profile["occlusion_cover"]), "grey": int(rng.integers(30, 140))}
    return p


def _poly_mask(size: tuple[int, int], quad: np.ndarray) -> np.ndarray:
    m = Image.new("L", size, 0)
    ImageDraw.Draw(m).polygon([tuple(map(float, q)) for q in quad], fill=255)
    return np.asarray(m) > 127


def _motion_blur(arr: np.ndarray, n: int, angle_deg: float) -> np.ndarray:
    dx, dy = math.cos(math.radians(angle_deg)), math.sin(math.radians(angle_deg))
    pad = n
    padded = np.pad(arr, ((pad, pad), (pad, pad), (0, 0)), mode="edge")
    h, w = arr.shape[:2]
    acc = np.zeros_like(arr)
    for i in range(n):
        t = i - (n - 1) / 2
        ox, oy = int(round(t * dx)), int(round(t * dy))
        acc += padded[pad + oy : pad + oy + h, pad + ox : pad + ox + w]
    return acc / n


def apply_degradations(img: Image.Image, p: dict[str, Any], scene: SceneResult, rng: np.random.Generator) -> tuple[Image.Image, dict[str, Any]]:
    """brightness/contrast -> shadow -> occlusion -> motion blur -> low resolution -> noise. Returns image + what was applied."""
    W, H = img.size
    arr = np.asarray(img, dtype=np.float32).copy()
    rec: dict[str, Any] = {}
    arr = (arr - 128.0) * p["contrast"] + 128.0
    arr *= p["brightness"]
    if p["time_of_day"] == "night":
        arr *= np.array([0.92, 0.96, 1.08], dtype=np.float32)

    # shadow over a fraction of the plate (half-plane, feathered)
    if p["shadow"]:
        sh = p["shadow"]
        th = math.radians(sh["theta_deg"])
        n = np.array([math.cos(th), math.sin(th)])
        x0, y0, x1, y1 = scene.plate_quad[:, 0].min(), scene.plate_quad[:, 1].min(), scene.plate_quad[:, 0].max(), scene.plate_quad[:, 1].max()
        gx, gy = np.meshgrid(np.linspace(x0, x1, 40), np.linspace(y0, y1, 20))
        proj = gx * n[0] + gy * n[1]
        t = float(np.quantile(proj, 1.0 - sh["cover"]))
        yy, xx = np.mgrid[0:H, 0:W]
        mask = ((xx * n[0] + yy * n[1]) > t) & (xx >= x0 - 0.8 * (x1 - x0)) & (xx <= x1 + 0.8 * (x1 - x0)) & (yy >= y0 - 0.8 * (y1 - y0)) & (yy <= y1 + 0.8 * (y1 - y0))
        m = Image.fromarray((mask * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(2))
        arr *= (1.0 - sh["opacity"] * (np.asarray(m, dtype=np.float32) / 255.0))[..., None]
        rec["shadow"] = dict(sh, plate_cover_measured=float(_poly_mask((W, H), scene.plate_quad)[mask].sum() / max(1, _poly_mask((W, H), scene.plate_quad).sum())))
    else:
        rec["shadow"] = None

    # partial occlusion: inside the OCR region's bounding box, never touching the DEMO strip
    rec["occlusion"] = None
    if p["occlusion"]:
        ox0, oy0, ox1, oy1 = scene.ocr_quad[:, 0].min(), scene.ocr_quad[:, 1].min(), scene.ocr_quad[:, 0].max(), scene.ocr_quad[:, 1].max()
        bw, bh = ox1 - ox0, oy1 - oy0
        strip = _poly_mask((W, H), scene.strip_quad)
        for _ in range(12):
            rw = bw * float(rng.uniform(0.15, 0.4))
            rh = min(bh * 0.9, p["occlusion"]["cover"] * bw * bh / rw)
            rx = float(rng.uniform(ox0, max(ox0, ox1 - rw)))
            ry = float(rng.uniform(oy0, max(oy0, oy1 - rh)))
            x_a, y_a, x_b, y_b = int(round(rx)), int(round(ry)), int(round(rx + rw)), int(round(ry + rh))
            if strip[max(0, y_a) : y_b, max(0, x_a) : x_b].any():
                continue
            arr[max(0, y_a) : y_b, max(0, x_a) : x_b] = p["occlusion"]["grey"]
            rec["occlusion"] = {"rect_px": [x_a, y_a, x_b, y_b], "grey": p["occlusion"]["grey"], "ocr_bbox_cover": float((x_b - x_a) * (y_b - y_a) / (bw * bh))}
            break

    if p["motion_blur"]:
        arr = _motion_blur(arr, p["motion_blur"]["len"], p["motion_blur"]["angle_deg"])
    out = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))

    rec["downscale"] = None
    if p["downscale_plate_w"]:
        f = min(1.0, p["downscale_plate_w"] / scene.info["plate_px_width"])
        if f < 1.0:
            small = out.resize((max(64, round(W * f)), max(36, round(H * f))), Image.Resampling.BOX)
            out = small.resize((W, H), Image.Resampling.BILINEAR)
            rec["downscale"] = {"factor": f, "target_plate_w": p["downscale_plate_w"]}

    if p["noise_sigma"] > 0:
        noisy = np.asarray(out, dtype=np.float32) + rng.standard_normal((H, W, 3), dtype=np.float32) * p["noise_sigma"]
        out = Image.fromarray(np.clip(noisy, 0, 255).astype(np.uint8))
    rec["motion_blur"] = p["motion_blur"]
    rec["noise_sigma"] = p["noise_sigma"]
    rec["brightness"], rec["contrast"] = p["brightness"], p["contrast"]
    rec["jpeg_quality"] = p["jpeg_quality"]
    return out, rec


def encode_jpeg(img: Image.Image, quality: int) -> bytes:
    bio = io.BytesIO()
    img.save(bio, "JPEG", quality=int(quality), subsampling=2, optimize=False, progressive=False, comment=JPEG_COMMENT)
    return bio.getvalue()
