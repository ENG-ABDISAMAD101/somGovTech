"""Homographies, quadrilaterals and bounding boxes.

Coordinates are continuous image coordinates: an image of width w spans x in [0, w].
Quads are ordered top-left, top-right, bottom-right, bottom-left.
"""

from __future__ import annotations

import math

import numpy as np
from PIL import Image

Pt = tuple[float, float]


def rect_corners(w: float, h: float) -> np.ndarray:
    return np.array([[0, 0], [w, 0], [w, h], [0, h]], dtype=np.float64)


def homography(src: np.ndarray, dst: np.ndarray) -> np.ndarray:
    a = []
    b = []
    for (x, y), (u, v) in zip(src, dst):
        a.append([x, y, 1, 0, 0, 0, -u * x, -u * y])
        b.append(u)
        a.append([0, 0, 0, x, y, 1, -v * x, -v * y])
        b.append(v)
    h = np.linalg.solve(np.array(a, dtype=np.float64), np.array(b, dtype=np.float64))
    return np.append(h, 1.0).reshape(3, 3)


def apply_h(h: np.ndarray, pts: np.ndarray) -> np.ndarray:
    pts = np.asarray(pts, dtype=np.float64).reshape(-1, 2)
    p = np.hstack([pts, np.ones((len(pts), 1))]) @ h.T
    return p[:, :2] / p[:, 2:3]


def translation(tx: float, ty: float) -> np.ndarray:
    return np.array([[1, 0, tx], [0, 1, ty], [0, 0, 1]], dtype=np.float64)


def scaling(s: float) -> np.ndarray:
    return np.array([[s, 0, 0], [0, s, 0], [0, 0, 1]], dtype=np.float64)


def rotation_about(deg: float, cx: float, cy: float) -> np.ndarray:
    t = math.radians(deg)
    c, s = math.cos(t), math.sin(t)
    r = np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]], dtype=np.float64)
    return translation(cx, cy) @ r @ translation(-cx, -cy)


def pil_coeffs(h: np.ndarray) -> tuple[float, ...]:
    """Coefficients for Image.transform(PERSPECTIVE), which maps OUTPUT pixels back to INPUT pixels."""
    inv = np.linalg.inv(h)
    inv = inv / inv[2, 2]
    return tuple(float(v) for v in inv.reshape(-1)[:8])


def warp(img: Image.Image, h: np.ndarray, size: tuple[int, int], resample=Image.Resampling.BICUBIC, fill=None) -> Image.Image:
    """Warp so that a source point p lands at apply_h(h, p) in the output."""
    return img.transform(size, Image.Transform.PERSPECTIVE, pil_coeffs(h), resample, fillcolor=fill)


def plate_quad(cx: float, cy: float, w: float, h: float, yaw: float, pitch: float, roll: float, f_mult: float = 2.5) -> tuple[np.ndarray, float]:
    """Project a flat plate rotated in 3D. Returns (quad, corner shift as a fraction of width vs the roll-only quad)."""
    pts = np.array([[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]], dtype=np.float64)
    r = math.radians(roll)
    rot = np.array([[math.cos(r), -math.sin(r)], [math.sin(r), math.cos(r)]])
    pts = pts @ rot.T
    base = pts + np.array([cx, cy])
    ya, pi = math.radians(yaw), math.radians(pitch)
    x, y = pts[:, 0], pts[:, 1]
    z = x * math.sin(ya)
    x = x * math.cos(ya)
    y2 = y * math.cos(pi) - z * math.sin(pi)
    z2 = y * math.sin(pi) + z * math.cos(pi)
    f = f_mult * w
    s = f / (f + z2)
    quad = np.stack([cx + x * s, cy + y2 * s], axis=1)
    shift = float(np.max(np.linalg.norm(quad - base, axis=1)) / w)
    return quad, shift


def polygon_area(poly: np.ndarray) -> float:
    x, y = poly[:, 0], poly[:, 1]
    return float(abs(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1))) / 2)


def clip_to_rect(poly: np.ndarray, w: float, h: float) -> np.ndarray:
    """Sutherland-Hodgman clip of a polygon against [0,w]x[0,h]."""
    out = [tuple(p) for p in poly]
    edges = [
        (lambda p: p[0] >= 0, lambda a, b: (0.0, a[1] + (b[1] - a[1]) * (0 - a[0]) / (b[0] - a[0]))),
        (lambda p: p[0] <= w, lambda a, b: (w, a[1] + (b[1] - a[1]) * (w - a[0]) / (b[0] - a[0]))),
        (lambda p: p[1] >= 0, lambda a, b: (a[0] + (b[0] - a[0]) * (0 - a[1]) / (b[1] - a[1]), 0.0)),
        (lambda p: p[1] <= h, lambda a, b: (a[0] + (b[0] - a[0]) * (h - a[1]) / (b[1] - a[1]), h)),
    ]
    for inside, cut in edges:
        src, out = out, []
        if not src:
            break
        prev = src[-1]
        for cur in src:
            if inside(cur):
                if not inside(prev):
                    out.append(cut(prev, cur))
                out.append(cur)
            elif inside(prev):
                out.append(cut(prev, cur))
            prev = cur
    return np.array(out, dtype=np.float64).reshape(-1, 2)


def visible_fraction(quad: np.ndarray, w: float, h: float) -> float:
    area = polygon_area(quad)
    if area <= 0:
        return 0.0
    clipped = clip_to_rect(quad, w, h)
    return polygon_area(clipped) / area if len(clipped) >= 3 else 0.0


def points_bbox(pts: np.ndarray) -> tuple[float, float, float, float]:
    pts = np.asarray(pts).reshape(-1, 2)
    return float(pts[:, 0].min()), float(pts[:, 1].min()), float(pts[:, 0].max()), float(pts[:, 1].max())


def clip_box(box: tuple[float, float, float, float], w: float, h: float) -> tuple[float, float, float, float]:
    return max(0.0, box[0]), max(0.0, box[1]), min(float(w), box[2]), min(float(h), box[3])


def box_iou(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def box_inside(inner: tuple[float, float, float, float], outer: tuple[float, float, float, float], tol: float = 1.0) -> bool:
    return inner[0] >= outer[0] - tol and inner[1] >= outer[1] - tol and inner[2] <= outer[2] + tol and inner[3] <= outer[3] + tol


def to_yolo(box: tuple[float, float, float, float], w: int, h: int) -> tuple[float, float, float, float]:
    x0, y0, x1, y1 = box
    return ((x0 + x1) / 2 / w, (y0 + y1) / 2 / h, (x1 - x0) / w, (y1 - y0) / h)


def mask_bbox(h_total: np.ndarray, src_size: tuple[int, int], supersample: int = 8) -> tuple[float, float, float, float]:
    """Bounding box measured on a rasterised, supersampled warp of the plate (independent of the corner maths)."""
    quad = apply_h(h_total, rect_corners(*src_size))
    x0, y0, x1, y1 = points_bbox(quad)
    wx0, wy0 = math.floor(x0) - 2, math.floor(y0) - 2
    ww, wh = math.ceil(x1) + 2 - wx0, math.ceil(y1) + 2 - wy0
    m = scaling(supersample) @ translation(-wx0, -wy0) @ h_total
    mask = Image.new("L", src_size, 255).transform((ww * supersample, wh * supersample), Image.Transform.PERSPECTIVE, pil_coeffs(m), Image.Resampling.BILINEAR, fillcolor=0)
    arr = np.asarray(mask) > 127
    if not arr.any():
        return (0.0, 0.0, 0.0, 0.0)
    ys, xs = np.where(arr)
    return (wx0 + xs.min() / supersample, wy0 + ys.min() / supersample, wx0 + (xs.max() + 1) / supersample, wy0 + (ys.max() + 1) / supersample)
