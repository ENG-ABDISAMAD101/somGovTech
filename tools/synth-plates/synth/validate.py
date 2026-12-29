"""Sample-level and dataset-level validation. A sample failing any check is rejected, never silently kept."""

from __future__ import annotations

import io
import json
from pathlib import Path
from typing import Any, Iterable

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from .geometry import (
    box_inside,
    box_iou,
    clip_box,
    homography,
    mask_bbox,
    points_bbox,
    rect_corners,
    visible_fraction,
    warp,
)
from .identity import edit_distance
from .plate_render import FontProvider, render_strip, strip_layout
from .spec import CATEGORIES, SPLITS, CategorySpec


class Rejected(Exception):
    def __init__(self, reasons: list[str]) -> None:
        super().__init__("; ".join(reasons))
        self.reasons = reasons


_STRIP_W = 240
_template_cache: dict[tuple[str, str], np.ndarray] = {}
OVERSAMPLE = 3  # DEMO measurements are taken on the strip rectified at 3x the image's own resolution
SEGMENTS = 10  # contrast is checked in this many column segments per text line (visibility measure)
MIN_ROW_DENSITY = 0.06  # fraction of a line's glyph columns that must be 'ink' for a row to count as glyph


def _luma(img: Image.Image) -> np.ndarray:
    return np.asarray(img.convert("L"), dtype=np.float64)


def strip_template(spec: CategorySpec, fonts: FontProvider) -> np.ndarray:
    """Clean strip luminance at a fixed small size, for the supplementary correlation check."""
    key = (spec.name, fonts.info.sha256)
    if key not in _template_cache:
        strip = render_strip(spec, fonts)
        h = max(8, round(_STRIP_W * spec.strip_h / spec.canvas[0]))
        _template_cache[key] = _luma(strip.resize((_STRIP_W, h), Image.Resampling.LANCZOS))
    return _template_cache[key]


def rectify(img: Image.Image, quad: np.ndarray, size: tuple[int, int]) -> Image.Image:
    return warp(img, homography(np.asarray(quad, dtype=np.float64), rect_corners(*size)), size, Image.Resampling.BILINEAR)


def ncc(a: np.ndarray, b: np.ndarray) -> float:
    a = a - a.mean()
    b = b - b.mean()
    den = float(np.sqrt((a * a).sum() * (b * b).sum()))
    return float((a * b).sum() / den) if den > 1e-9 else 0.0


def strip_ncc(img: Image.Image, strip_quad: np.ndarray, template: np.ndarray) -> float:
    h, w = template.shape
    return ncc(_luma(rectify(img, strip_quad, (w, h))), template)


def strip_band_height(strip_quad: np.ndarray) -> float:
    left = float(np.linalg.norm(strip_quad[3] - strip_quad[0]))
    right = float(np.linalg.norm(strip_quad[2] - strip_quad[1]))
    return min(left, right)


def _poly_mask(size: tuple[int, int], quad: np.ndarray) -> np.ndarray:
    m = Image.new("L", size, 0)
    ImageDraw.Draw(m).polygon([tuple(map(float, q)) for q in quad], fill=255)
    return np.asarray(m) > 127


def _max_filter(mask: np.ndarray, radius: int) -> np.ndarray:
    im = Image.fromarray((mask * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(2 * radius + 1))
    return np.asarray(im) > 127


def measure_demo(img: Image.Image, strip_quad: np.ndarray, spec: CategorySpec, fonts: FontProvider, occlusion_rect: list[int] | None = None, min_contrast: float = 40.0) -> dict[str, float]:
    """Measure the DEMO marking on the FINAL decoded image.

    * text_height_px: glyph (capital-letter) height. min(measured ink extent, geometric height) over all text lines.
      It is the glyph height, not the strip-band height.
    * text_contrast: median luminance of glyph-core pixels minus median luminance of the black background right next to the
      glyphs, in 0-255 levels, minimum over text lines. Glyph/background pixels come from the known clean glyph mask warped
      onto the tracked strip quad.
    * strip_visible: fraction of the strip inside the frame x fraction of unoccluded x fraction of glyph segments whose
      contrast reaches `min_contrast`.
    """
    W, H = img.size
    layout = strip_layout(spec, fonts)
    cw, ch = layout.image.size
    q = np.asarray(strip_quad, dtype=np.float64)
    top, bot = np.linalg.norm(q[1] - q[0]), np.linalg.norm(q[2] - q[3])
    left, right = np.linalg.norm(q[3] - q[0]), np.linalg.norm(q[2] - q[1])
    sx, sy = (top + bot) / 2 / cw, (left + right) / 2 / ch
    sy_min = min(left, right) / ch
    out_w, out_h = max(16, round(cw * sx * OVERSAMPLE)), max(16, round(ch * sy * OVERSAMPLE))
    lum = _luma(rectify(img, q, (out_w, out_h)))
    mask = np.asarray(layout.mask.resize((out_w, out_h), Image.Resampling.BILINEAR), dtype=np.float64) / 255.0
    box = np.zeros((out_h, out_w), dtype=bool)
    bx0, by0, bx1, by1 = layout.text_box
    box[round(by0 / ch * out_h) : round(by1 / ch * out_h), round(bx0 / cw * out_w) : round(bx1 / cw * out_w)] = True
    core = mask >= 0.9
    near = _max_filter(mask > 0.05, 3 * OVERSAMPLE)
    inner = _max_filter(mask > 0.05, OVERSAMPLE)
    ring = near & ~inner & box
    smooth = np.asarray(Image.fromarray(np.clip(lum, 0, 255).astype(np.uint8)).filter(ImageFilter.BoxBlur(1)), dtype=np.float64)

    contrasts, heights_meas, heights_geom = [], [], []
    seg_pass = seg_total = 0
    for line in layout.lines:
        r0, r1 = round(line.rows[0] / ch * out_h), round(line.rows[1] / ch * out_h)
        c0, c1 = round(line.cols[0] / cw * out_w), round(line.cols[1] / cw * out_w)
        lc, lr = core[r0:r1, c0:c1], ring[max(0, r0 - 3 * OVERSAMPLE) : r1 + 3 * OVERSAMPLE, c0:c1]
        lum_core = lum[r0:r1, c0:c1][lc]
        lum_ring = lum[max(0, r0 - 3 * OVERSAMPLE) : r1 + 3 * OVERSAMPLE, c0:c1][lr]
        if lum_core.size < 10 or lum_ring.size < 10:
            contrasts.append(0.0)
            heights_meas.append(0.0)
        else:
            med_t, med_b = float(np.median(lum_core)), float(np.median(lum_ring))
            contrasts.append(med_t - med_b)
            mid = (med_t + med_b) / 2
            band_r0 = max(0, r0 - int(0.3 * (r1 - r0)))
            band_r1 = min(out_h, r1 + int(0.3 * (r1 - r0)))
            ink = smooth[band_r0:band_r1, c0:c1] > mid if med_t > med_b else np.zeros((band_r1 - band_r0, c1 - c0), dtype=bool)
            dens = ink.mean(axis=1)
            rows = np.where(dens >= MIN_ROW_DENSITY)[0]
            if rows.size:
                runs = np.split(rows, np.where(np.diff(rows) > 1)[0] + 1)
                best = max(runs, key=len)
                heights_meas.append(len(best) / OVERSAMPLE)
            else:
                heights_meas.append(0.0)
            # segment-wise contrast (visibility)
            edges = np.linspace(0, c1 - c0, SEGMENTS + 1).astype(int)
            for a, b2 in zip(edges[:-1], edges[1:]):
                tc = lum[r0:r1, c0:c1][:, a:b2][lc[:, a:b2]]
                bc = lum[max(0, r0 - 3 * OVERSAMPLE) : r1 + 3 * OVERSAMPLE, c0:c1][:, a:b2][lr[:, a:b2]]
                if tc.size >= 6 and bc.size >= 6:
                    seg_total += 1
                    seg_pass += int(np.median(tc) - np.median(bc) >= min_contrast)
        heights_geom.append((line.rows[1] - line.rows[0]) * sy_min)
    occl = 0.0
    if occlusion_rect:
        sm = _poly_mask((W, H), q)
        om = np.zeros((H, W), dtype=bool)
        x0, y0, x1, y1 = occlusion_rect
        om[max(0, y0) : max(0, y1), max(0, x0) : max(0, x1)] = True
        occl = float((sm & om).sum() / max(1, sm.sum()))
    in_frame = visible_fraction(q, W, H)
    seg_frac = seg_pass / seg_total if seg_total else 0.0
    return {
        "text_height_px": min(min(heights_meas), min(heights_geom)),
        "text_height_measured_px": min(heights_meas),
        "text_height_geometric_px": min(heights_geom),
        "text_contrast": min(contrasts),
        "strip_in_frame": in_frame,
        "strip_unoccluded": 1.0 - occl,
        "strip_segments_ok": seg_frac,
        "strip_visible": in_frame * (1.0 - occl) * seg_frac,
        "strip_band_px": strip_band_height(q),
        "strip_ncc": strip_ncc(img, q, strip_template(spec, fonts)),
    }


def check_sample(
    spec: CategorySpec,
    img: Image.Image,
    plate_quad: np.ndarray,
    strip_quad: np.ndarray,
    vehicle_box: tuple[float, float, float, float],
    h_total: np.ndarray,
    corner_shift: float,
    occlusion: dict | None,
    fonts: FontProvider,
    thresholds: dict[str, Any],
) -> tuple[list[str], dict[str, float]]:
    """Return (failures, measured values). `img` must be the decoded final image (after degradation and JPEG)."""
    W, H = img.size
    fails: list[str] = []
    m: dict[str, float] = {}
    m["plate_visible"] = visible_fraction(plate_quad, W, H)
    if m["plate_visible"] < thresholds["min_quad_visible"]:
        fails.append(f"plate only {m['plate_visible']:.2f} visible")
    m.update(measure_demo(img, strip_quad, spec, fonts, (occlusion or {}).get("rect_px"), thresholds["min_demo_text_contrast"]))
    if m["text_height_px"] < thresholds["min_demo_text_height_px"]:
        fails.append(f"DEMO text only {m['text_height_px']:.1f}px tall")
    if m["text_contrast"] < thresholds["min_demo_text_contrast"]:
        fails.append(f"DEMO text contrast {m['text_contrast']:.0f}/255")
    if m["strip_visible"] < thresholds["min_strip_visible"]:
        fails.append(f"DEMO strip only {m['strip_visible']:.2f} visible")
    if m["strip_ncc"] < thresholds["min_strip_ncc"]:
        fails.append(f"DEMO strip correlation {m['strip_ncc']:.2f} (supplementary)")
    pb = points_bbox(plate_quad)
    mb = mask_bbox(h_total, spec.canvas)
    m["bbox_iou"] = box_iou(pb, mb)
    if m["bbox_iou"] < thresholds["min_bbox_iou"]:
        fails.append(f"plate bbox/mask IoU {m['bbox_iou']:.4f}")
    vb = clip_box(vehicle_box, W, H)
    if not box_inside(clip_box(pb, W, H), vb, tol=2.0):
        fails.append("plate box not inside vehicle box")
    if vb[2] - vb[0] < 8 or vb[3] - vb[1] < 8:
        fails.append("vehicle box degenerate")
    m["corner_shift"] = corner_shift
    if corner_shift > thresholds.get("max_corner_shift_frac", 0.18) + 1e-9:
        fails.append(f"perspective corner shift {corner_shift:.3f} too large")
    return fails, m


def check_leakage(records: Iterable[dict[str, Any]], min_distance: int) -> list[str]:
    """records need: scene_id, base_id, split, plate.normalized, plate.ocr_key. Returns problems (empty = no leakage)."""
    recs = list(records)
    errs: list[str] = []
    scene_split: dict[str, str] = {}
    base_split: dict[str, str] = {}
    for r in recs:
        for table, key in ((scene_split, r["scene_id"]), (base_split, r["base_id"])):
            if table.setdefault(key, r["split"]) != r["split"]:
                errs.append(f"{key} appears in splits {table[key]} and {r['split']}")
    plates: dict[str, tuple[str, str]] = {}
    for r in recs:
        plates.setdefault(r["base_id"], (r["split"], r["plate"]["normalized"] + "|" + r["plate"]["ocr_key"]))
    items = [(b, s, *v.split("|")) for b, (s, v) in plates.items()]
    for i, (b1, s1, t1, k1) in enumerate(items):
        for b2, s2, t2, k2 in items[i + 1 :]:
            if t1 == t2:
                errs.append(f"identity text shared by {b1} and {b2}")
            elif k1 == k2:
                errs.append(f"OCR key shared by {b1} and {b2}")
            elif edit_distance(t1, t2) < min_distance and s1 != s2:
                errs.append(f"cross-split near duplicate {b1}/{b2}")
    return errs


def parse_yolo_line(line: str) -> tuple[int, float, float, float, float]:
    parts = line.split()
    if len(parts) != 5:
        raise ValueError(f"expected 5 fields, got {len(parts)}")
    cls = int(parts[0])
    cx, cy, w, h = (float(v) for v in parts[1:])
    if not (0 <= cx <= 1 and 0 <= cy <= 1 and 0 < w <= 1 and 0 < h <= 1):
        raise ValueError("values outside [0,1] or non-positive size")
    if cx - w / 2 < -1e-6 or cx + w / 2 > 1 + 1e-6 or cy - h / 2 < -1e-6 or cy + h / 2 > 1 + 1e-6:
        raise ValueError("box extends outside the image")
    return cls, cx, cy, w, h


def validate_dataset(root: str | Path, fonts: FontProvider | None = None) -> list[str]:
    """Audit a generated dataset directory on disk. Returns problems; an empty list means it passed."""
    from .writers import sha256_file  # local import: writers imports this module's siblings

    root = Path(root)
    errs: list[str] = []
    try:
        manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        return [f"manifest unreadable: {exc}"]
    cfg = manifest["config"]
    th = cfg["thresholds"]
    fonts = fonts or FontProvider()
    metas = sorted((root / "meta").glob("*/*.json"))
    records = [json.loads(p.read_text(encoding="utf-8")) for p in metas]
    exp = manifest["expected"]
    if len(records) != exp["images"]:
        errs.append(f"sample count {len(records)} != expected {exp['images']}")
    base_ids = {r["base_id"] for r in records}
    if len(base_ids) != exp["base"]:
        errs.append(f"base sample count {len(base_ids)} != expected {exp['base']}")
    for split in SPLITS:
        got = len({r["base_id"] for r in records if r["split"] == split})
        if got != exp["per_split"][split]:
            errs.append(f"split {split}: {got} base samples != expected {exp['per_split'][split]}")
    for cat in CATEGORIES:
        for split in SPLITS:
            got = len({r["base_id"] for r in records if r["split"] == split and r["category"] == cat})
            want = cfg["counts"][cat][split]
            if got != want:
                errs.append(f"{cat}/{split}: {got} != {want}")
    errs += check_leakage(records, th["min_edit_distance"])

    ocr_rows: dict[str, str] = {}
    for split in SPLITS:
        tsv = root / "ocr" / f"labels.{split}.tsv"
        if tsv.exists():
            for line in tsv.read_text(encoding="utf-8").splitlines()[1:]:
                f = line.split("\t")
                ocr_rows[f[0]] = f[1].replace("\\n", "\n")
    for r in records:
        sid = r["sample_id"]
        for sub in ("vehicle_det", "plate_det"):
            lab = root / sub / "labels" / r["split"] / f"{sid}.txt"
            try:
                lines = lab.read_text(encoding="utf-8").splitlines()
                if len(lines) != 1:
                    errs.append(f"{sid}: {sub} label has {len(lines)} lines")
                    continue
                cls, *_ = parse_yolo_line(lines[0])
                want = CATEGORIES[r["category"]].class_id if sub == "vehicle_det" else 0
                if cls != want:
                    errs.append(f"{sid}: {sub} class {cls} != {want}")
            except Exception as exc:  # noqa: BLE001
                errs.append(f"{sid}: {sub} label invalid: {exc}")
        key = f"ocr/images/{r['split']}/{sid}.png"
        if ocr_rows.get(key) != r["plate"]["exact_text"]:
            errs.append(f"{sid}: OCR TSV text differs from sidecar")
        d = r["demo"]
        if d["strip_visible"] < th["min_strip_visible"] or d["text_height_px"] < th["min_demo_text_height_px"] or d["text_contrast"] < th["min_demo_text_contrast"]:
            errs.append(f"{sid}: DEMO marking not recorded as compliant")
        if r["plate"]["normalized"] != "".join(ch for ch in r["plate"]["exact_text"] if ch.isalnum()):
            errs.append(f"{sid}: normalized text inconsistent")
        if "DEMO" in r["plate"]["exact_text"]:
            errs.append(f"{sid}: DEMO text inside OCR ground truth")
        img_path = root / "vehicle_det" / "images" / r["split"] / f"{sid}.jpg"
        try:
            with Image.open(img_path) as im:
                im.load()
                spec = CATEGORIES[r["category"]]
                occ = (r["augmentation"]["applied"].get("occlusion") or {}).get("rect_px")
                mm = measure_demo(im.convert("RGB"), np.array(r["strip_quad"]), spec, fonts, occ, th["min_demo_text_contrast"])
                if mm["text_height_px"] < th["min_demo_text_height_px"]:
                    errs.append(f"{sid}: stored image DEMO text {mm['text_height_px']:.1f}px < {th['min_demo_text_height_px']}")
                if mm["text_contrast"] < th["min_demo_text_contrast"]:
                    errs.append(f"{sid}: stored image DEMO contrast {mm['text_contrast']:.0f} < {th['min_demo_text_contrast']}")
                if mm["strip_visible"] < th["min_strip_visible"]:
                    errs.append(f"{sid}: stored image DEMO visibility {mm['strip_visible']:.2f} < {th['min_strip_visible']}")
                if mm["strip_ncc"] < th["min_strip_ncc"]:
                    errs.append(f"{sid}: stored image strip correlation {mm['strip_ncc']:.2f} < {th['min_strip_ncc']}")
                if b"SYNTHETIC-DEMO" not in (im.info.get("comment") or b""):
                    errs.append(f"{sid}: missing SYNTHETIC-DEMO file marker")
        except Exception as exc:  # noqa: BLE001
            errs.append(f"{sid}: image unreadable: {exc}")
    for rel, digest in manifest["files"].items():
        p = root / rel
        if not p.exists():
            errs.append(f"missing file {rel}")
        elif sha256_file(p) != digest:
            errs.append(f"hash mismatch {rel}")
    return errs
