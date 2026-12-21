from __future__ import annotations

import re
from collections import Counter, defaultdict
from typing import Any

import cv2
import numpy as np

_MIN_PLATE_W = 48


def crop_is_ocr_worthy(bgr: np.ndarray, *, min_w: int = _MIN_PLATE_W, min_laplacian: float = 35.0) -> bool:
    """Skip blurry / tiny / washed-out plate crops before expensive OCR."""
    if bgr is None or bgr.size == 0:
        return False
    h, w = bgr.shape[:2]
    if w < min_w or h < 10:
        return False
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY) if bgr.ndim == 3 else bgr
    sharp = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    if sharp < min_laplacian:
        return False
    mean = float(gray.mean())
    # Reject near-black / near-white glare slabs
    if mean < 18 or mean > 245:
        return False
    return True


def normalize_plate(text: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", (text or "").upper())


def looks_like_plate(text: str) -> bool:
    """Strict plate shapes only — reject ad fragments (TC375, F3CLJ1, EZ268).

    Tax GREEN/RED still requires unique registry match later. Loose near-miss patterns
    are handled only inside resolve_ocr_against_registry, not as display plates.
    """
    t = normalize_plate(text)
    if len(t) < 5 or len(t) > 10:
        return False
    digits = sum(c.isdigit() for c in t)
    letters = sum(c.isalpha() for c in t)
    if digits < 2 or letters < 1:
        return False
    if letters == 1 and digits < 4:
        return False
    if re.search(r"(.)\1{3,}", t):
        return False
    if t in {"NONE", "NULL", "TEST", "VIDEO", "STAYLOCAL", "APPLYNOW", "TMGR801"}:
        return False
    # Reject letter-heavy garbage (F3CLJ1, TMM68801P-style ads)
    if letters >= 4 and digits <= 2:
        return False
    return bool(
        # MGD4821, BN2290, AI5370 — require ≥4 digits (rejects TC375 / EZ268 / LL342)
        re.match(r"^[A-Z]{1,3}\d{4,6}$", t)
        # OCR collapse AI5370 → A15370
        or re.match(r"^[A-Z]\d{4,6}$", t)
        # Interleaved: M7A937, M3L91
        or re.match(r"^[A-Z]\d[A-Z]\d{2,4}$", t)
        or re.match(r"^[A-Z]{2}\d{4,5}$", t)
        # Soft OCR near-miss (Y74937 / M74937)
        or re.match(r"^[A-Z]\d{5}$", t)
        or (letters == 0 and 5 <= digits <= 6)
    )


def format_plate(text: str) -> str:
    t = normalize_plate(text)
    # Keep interleaved plates compact (M7A937) — do not insert spaces that break display
    if re.match(r"^[A-Z]\d[A-Z]\d{2,4}$", t) or re.match(r"^[A-Z]{2}\d[A-Z]\d{2,4}$", t):
        return t
    m = re.match(r"^([A-Z]{1,3})(\d{1,4})([A-Z]{1,3})$", t)
    if m:
        return f"{m.group(1)}{m.group(2)} {m.group(3)}"
    if len(t) >= 6 and t[:3].isalpha() and t[3:].isdigit():
        return f"{t[:3]}-{t[3:]}"
    return t


class PlateReader:
    def __init__(self) -> None:
        self._reader = None
        self._engine = "none"

    def _ensure(self) -> None:
        if self._reader is not None:
            return
        try:
            from paddleocr import PaddleOCR  # type: ignore

            self._reader = PaddleOCR(use_angle_cls=True, lang="en", show_log=False, use_gpu=False)
            self._engine = "paddleocr"
            return
        except Exception:
            pass
        import easyocr

        self._reader = easyocr.Reader(["en"], gpu=False)
        self._engine = "easyocr"

    @property
    def engine(self) -> str:
        self._ensure()
        return self._engine

    def _white_plate_panel(self, bgr: np.ndarray) -> np.ndarray | None:
        """Tight crop to the bright plate panel — ignore canopy ads on tall vehicle crops."""
        if bgr is None or bgr.size == 0:
            return None
        h, w = bgr.shape[:2]
        # Already a plate-shaped crop — do not re-crop / mask (would clip characters)
        if w >= _MIN_PLATE_W and h > 0 and (w / max(1, h)) >= 2.0 and h <= 160:
            return None
        hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
        # Bright / low-saturation ≈ white plate body
        mask = cv2.inRange(hsv, (0, 0, 145), (180, 85, 255))
        mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((3, 9), np.uint8), iterations=2)
        # Canopy ads only on tall portrait vehicle crops — band crops already exclude the roof,
        # and Bajaj rear plates often sit near the TOP of those bands.
        tall_vehicle = h >= 220 and h > w * 0.85
        if tall_vehicle:
            mask[: int(h * 0.38), :] = 0
        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        best = None
        best_score = 0.0
        for cnt in contours:
            x, y, ww, hh = cv2.boundingRect(cnt)
            area = ww * hh
            if area < 0.008 * w * h or area > 0.25 * w * h:
                continue
            # Full-width glare / bumper chrome is not a plate
            if ww > 0.72 * w:
                continue
            aspect = ww / max(1, hh)
            if aspect < 2.0 or aspect > 6.5:
                continue
            cy = (y + hh / 2) / h
            if tall_vehicle and (cy < 0.40 or cy > 0.88):
                continue
            if not tall_vehicle and cy > 0.85:
                continue
            cx = (x + ww / 2) / w
            # Prefer horizontally centered plates; on bands, prefer upper-mid (rear plate height)
            cy_target = 0.60 if tall_vehicle else 0.28
            score = area * aspect * (1.15 - abs(cx - 0.5)) * (1.2 - abs(cy - cy_target) * 0.6)
            if score > best_score:
                best_score = score
                pad = 6
                best = bgr[max(0, y - pad) : min(h, y + hh + pad), max(0, x - pad) : min(w, x + ww + pad)]
        return best

    def _preprocess(self, panel: np.ndarray) -> list[np.ndarray]:
        scale = 6.0 if panel.shape[1] <= 360 else 3.5
        up = cv2.resize(panel, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
        gray = cv2.cvtColor(up, cv2.COLOR_BGR2GRAY)
        clahe = cv2.createCLAHE(3.0, (4, 4)).apply(gray)
        bil = cv2.bilateralFilter(clahe, 9, 75, 75)
        adapt = cv2.adaptiveThreshold(bil, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, 31, 5)
        return [adapt, clahe]

    def _variants(self, bgr: np.ndarray) -> list[np.ndarray]:
        """Adaptive-threshold first — also OCR full crop when panel crop may be wrong."""
        # Never use `array or fallback` — NumPy raises ambiguous truth-value.
        panel = self._white_plate_panel(bgr)
        out: list[np.ndarray] = []
        if panel is not None and getattr(panel, "size", 0) > 0:
            out.extend(self._preprocess(panel))
        # Always include full-crop adaptive — band crops often already frame the plate
        out.extend(self._preprocess(bgr)[:1])
        return out

    def _consider(
        self,
        text: str,
        conf: float,
        best_text: str | None,
        best_conf: float,
        registry: list[str] | None = None,
    ) -> tuple[str | None, float]:
        text = normalize_plate(text)
        reg_hit = resolve_ocr_against_registry(text, registry or [])
        shaped = looks_like_plate(text)
        # Accept lower OCR confidence when shape is valid OR uniquely reconciles to registry
        min_conf = 0.10 if (shaped or reg_hit) else 0.35
        if not shaped and not reg_hit:
            return best_text, best_conf
        if conf < min_conf:
            return best_text, best_conf
        # Prefer registry-resolved canonical plate text
        cand = reg_hit or text
        cand_conf = max(conf, 0.35) if reg_hit else conf
        if best_text is None:
            return cand, cand_conf
        best_hit = resolve_ocr_against_registry(best_text, registry or [])
        if reg_hit and not best_hit:
            return cand, cand_conf
        if reg_hit and best_hit and cand_conf > best_conf:
            return cand, cand_conf
        if not reg_hit and best_hit:
            return best_text, best_conf
        if len(cand) > len(best_text) or (len(cand) == len(best_text) and cand_conf > best_conf):
            return cand, cand_conf
        return best_text, best_conf

    def read_crop(self, bgr: np.ndarray, registry: list[str] | None = None) -> tuple[str | None, float]:
        if bgr is None or bgr.size == 0 or bgr.shape[1] < _MIN_PLATE_W:
            return None, 0.0
        self._ensure()
        registry = registry or []
        best_text: str | None = None
        best_conf = 0.0
        for gray in self._variants(bgr):
            if self._engine == "paddleocr":
                try:
                    result = self._reader.ocr(gray, cls=True)
                except Exception:
                    result = None
                # Paddle may return [] / None — avoid truth-testing nested ndarrays
                lines = result[0] if isinstance(result, (list, tuple)) and result else []
                for line in lines or []:
                    best_text, best_conf = self._consider(
                        str(line[1][0]), float(line[1][1]), best_text, best_conf, registry
                    )
            else:
                try:
                    ocr = self._reader.readtext(
                        gray,
                        allowlist="ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
                        contrast_ths=0.1,
                        adjust_contrast=0.5,
                    )
                except Exception:
                    ocr = []
                if not ocr:
                    continue
                parts = sorted(ocr, key=lambda r: float(r[0][0][0]))
                # Prefer individual tokens first — joining ad fragments corrupts real plates
                for p in parts:
                    best_text, best_conf = self._consider(
                        str(p[1]), float(p[2]), best_text, best_conf, registry
                    )
                joined = normalize_plate("".join(p[1] for p in parts))
                conf = float(sum(float(p[2]) for p in parts) / max(1, len(parts)))
                best_text, best_conf = self._consider(joined, conf, best_text, best_conf, registry)
            if best_text and resolve_ocr_against_registry(best_text, registry):
                break
            if best_text and not registry:
                break
        if best_text:
            return format_plate(best_text), best_conf
        return None, 0.0


def plate_band_crop(frame: np.ndarray, x1: float, y1: float, x2: float, y2: float) -> np.ndarray | None:
    """Primary lower-front band — covers car bumpers and Bajaj nose plates."""
    crops = plate_band_crops(frame, x1, y1, x2, y2)
    return crops[0] if crops else None


def plate_band_crops(frame: np.ndarray, x1: float, y1: float, x2: float, y2: float) -> list[np.ndarray]:
    """Several plate windows — Bajaj rear plate sits mid-low; SUV bumper lower."""
    h, w = frame.shape[:2]
    bw, bh = x2 - x1, y2 - y1
    bands = (
        # Bajaj rear plate on red band (below canopy ads)
        (0.50, 0.78, 0.18, 0.18),
        # Bajaj / mid body fallback
        (0.38, 0.70, 0.16, 0.16),
        # SUV / car bumper
        (0.55, 0.95, 0.10, 0.10),
        (0.48, 0.88, 0.12, 0.12),
    )
    out: list[np.ndarray] = []
    for y0, y1r, x0, x1r in bands:
        py1 = int(max(0, y1 + bh * y0))
        py2 = int(min(h, y1 + bh * y1r))
        px1 = int(max(0, x1 + bw * x0))
        px2 = int(min(w, x2 - bw * x1r))
        if px2 - px1 < _MIN_PLATE_W or py2 - py1 < 10:
            continue
        out.append(frame[py1:py2, px1:px2])
    return out


def find_plate_rois(
    vehicle_bgr: np.ndarray, *, max_rois: int = 4
) -> list[tuple[np.ndarray, tuple[int, int, int, int]]]:
    """Detect plate-like rectangles inside a vehicle crop (not the whole vehicle).

    Uses edge density + aspect ratio — complementary to fixed band crops.
    Returns (crop, local_xyxy) sorted by score (best first). Empty if none found.
    """
    if vehicle_bgr is None or vehicle_bgr.size == 0:
        return []
    vh, vw = vehicle_bgr.shape[:2]
    if vw < 80 or vh < 60:
        return []
    gray = cv2.cvtColor(vehicle_bgr, cv2.COLOR_BGR2GRAY)
    gray = cv2.bilateralFilter(gray, 7, 50, 50)
    edges = cv2.Canny(gray, 60, 160)
    edges = cv2.dilate(edges, cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3)), iterations=1)
    contours, _ = cv2.findContours(edges, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    scored: list[tuple[float, tuple[int, int, int, int]]] = []
    min_area = max(400, int(0.004 * vw * vh))
    max_area = int(0.35 * vw * vh)
    for cnt in contours:
        x, y, w, h = cv2.boundingRect(cnt)
        area = w * h
        if area < min_area or area > max_area:
            continue
        aspect = w / max(1, h)
        if aspect < 1.6 or aspect > 7.5:
            continue
        # Prefer lower / mid vehicle body (plates rarely on roof)
        cy = (y + h / 2) / vh
        if cy < 0.25:
            continue
        pad_x = int(w * 0.08)
        pad_y = int(h * 0.15)
        x0 = max(0, x - pad_x)
        y0 = max(0, y - pad_y)
        x1 = min(vw, x + w + pad_x)
        y1 = min(vh, y + h + pad_y)
        if x1 - x0 < _MIN_PLATE_W or y1 - y0 < 12:
            continue
        # Edge density inside box as quality score
        roi_e = edges[y0:y1, x0:x1]
        dens = float(np.count_nonzero(roi_e)) / max(1, roi_e.size)
        score = dens * aspect * (1.0 + 0.3 * cy)
        scored.append((score, (x0, y0, x1, y1)))
    scored.sort(reverse=True)
    out: list[tuple[np.ndarray, tuple[int, int, int, int]]] = []
    for _, (x0, y0, x1, y1) in scored[:max_rois]:
        crop = vehicle_bgr[y0:y1, x0:x1]
        if crop_is_ocr_worthy(crop, min_laplacian=28.0):
            out.append((crop, (x0, y0, x1, y1)))
    return out


def detect_plate_panel_bbox(vehicle_bgr: np.ndarray) -> tuple[int, int, int, int] | None:
    """Return local xyxy of a physical license-plate panel — not canopy ads.

    Somali plates are small white/near-white rectangles on the bumper / mid-body.
    Yellow telecom ads and full-width canopy graphics are rejected.
    """
    if vehicle_bgr is None or vehicle_bgr.size == 0:
        return None
    h, w = vehicle_bgr.shape[:2]
    hsv = cv2.cvtColor(vehicle_bgr, cv2.COLOR_BGR2HSV)
    # Near-white / light-gray only — exclude saturated yellow/red ad panels
    mask = cv2.inRange(hsv, (0, 0, 150), (180, 55, 255))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((3, 9), np.uint8), iterations=2)
    # Plates sit mid-low; always blank the upper canopy / ad zone
    mask[: int(h * 0.42), :] = 0
    # Also blank extreme bottom undercarriage
    mask[int(h * 0.92) :, :] = 0
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    best = None
    best_score = 0.0
    for cnt in contours:
        x, y, ww, hh = cv2.boundingRect(cnt)
        area = ww * hh
        # Real plates are small relative to the vehicle body
        if area < 0.004 * w * h or area > 0.12 * w * h:
            continue
        if ww > 0.55 * w:
            continue
        aspect = ww / max(1, hh)
        if aspect < 2.2 or aspect > 6.0:
            continue
        cy = (y + hh / 2) / h
        if cy < 0.45 or cy > 0.90:
            continue
        cx = (x + ww / 2) / w
        # Prefer horizontally centered bumper / rear plate zone
        roi = vehicle_bgr[y : y + hh, x : x + ww]
        if roi.size == 0:
            continue
        # Reject yellow-ish panels that slipped the HSV mask
        mean_bgr = roi.reshape(-1, 3).mean(axis=0)
        if mean_bgr[0] < mean_bgr[2] - 25 and mean_bgr[1] > 100:
            # Strong yellow (B low, R/G high)
            continue
        gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
        # Plates need dark glyphs on light ground — require some contrast
        if float(gray.std()) < 18.0:
            continue
        score = (1.0 / max(1e-6, area / (w * h))) * aspect * (1.2 - abs(cx - 0.5)) * (1.0 + 0.4 * cy)
        if score > best_score:
            best_score = score
            pad = 4
            best = (
                max(0, x - pad),
                max(0, y - pad),
                min(w, x + ww + pad),
                min(h, y + hh + pad),
            )
    return best


def plate_crops_for_box(
    frame: np.ndarray, x1: float, y1: float, x2: float, y2: float
) -> list[np.ndarray]:
    """Plate ROIs: vehicle mid-body + bands + contour detector.

    Full mid-body matters: overlapping YOLO boxes make bumper bands hit the wrong vehicle
    (SUV AI-5370 was only readable from the vehicle crop, not bumper bands).
    """
    return [c for c, _ in plate_crops_with_meta(frame, x1, y1, x2, y2)]


def plate_crops_with_meta(
    frame: np.ndarray, x1: float, y1: float, x2: float, y2: float
) -> list[tuple[np.ndarray, dict[str, float] | None]]:
    """Plate ROIs with optional normalized frame plate_bbox for the best physical panel."""
    h, w = frame.shape[:2]
    ix1, iy1 = int(max(0, x1)), int(max(0, y1))
    ix2, iy2 = int(min(w, x2)), int(min(h, y2))
    if ix2 - ix1 < 80 or iy2 - iy1 < 60:
        return []
    vehicle = frame[iy1:iy2, ix1:ix2]
    vh, vw = vehicle.shape[:2]
    nw = max(1.0, float(w))
    nh = max(1.0, float(h))

    def norm_local(lx0: int, ly0: int, lx1: int, ly1: int) -> dict[str, float]:
        return {
            "x": (ix1 + lx0) / nw,
            "y": (iy1 + ly0) / nh,
            "w": max(1, lx1 - lx0) / nw,
            "h": max(1, ly1 - ly0) / nh,
        }

    # Physical plate panel first — preferred OCR + overlay target
    panel_xy = detect_plate_panel_bbox(vehicle)
    panel_crop = None
    panel_bbox = None
    if panel_xy is not None:
        px0, py0, px1, py1 = panel_xy
        panel_crop = vehicle[py0:py1, px0:px1]
        panel_bbox = norm_local(px0, py0, px1, py1)

    # Downscaled full vehicle — white-panel OCR found AI-5370 here when bands missed
    max_w = 420
    if vw > max_w:
        scale = max_w / float(vw)
        veh_ocr = cv2.resize(vehicle, (max_w, max(1, int(vh * scale))), interpolation=cv2.INTER_AREA)
    else:
        veh_ocr = vehicle
    # Mid-body / rear plate zone (skip canopy ads + wheels)
    mid = vehicle[int(vh * 0.30) : int(vh * 0.82), int(vw * 0.08) : int(vw * 0.92)]
    bands = plate_band_crops(frame, x1, y1, x2, y2)
    rois = find_plate_rois(vehicle, max_rois=2)

    # Prefer bumper/mid bands + contour ROIs for OCR; panel is a tight physical plate
    # when detected — never put canopy ads first.
    merged: list[tuple[np.ndarray, dict[str, float] | None]] = []
    if panel_crop is not None and crop_is_ocr_worthy(panel_crop, min_laplacian=22.0, min_w=40):
        merged.append((panel_crop, panel_bbox))
    for crop, (lx0, ly0, lx1, ly1) in rois:
        if len(merged) >= 5:
            break
        merged.append((crop, norm_local(lx0, ly0, lx1, ly1)))
    for crop in [*bands, mid, veh_ocr]:
        if crop is None or crop.size == 0:
            continue
        if not crop_is_ocr_worthy(crop, min_laplacian=18.0, min_w=40):
            continue
        # Carry detected plate_bbox as metadata even when OCR uses a band crop
        merged.append((crop, panel_bbox))
        if len(merged) >= 5:
            break
    return merged


def bbox_iou(a: dict[str, float], b: dict[str, float]) -> float:
    ax2, ay2 = a["x"] + a["w"], a["y"] + a["h"]
    bx2, by2 = b["x"] + b["w"], b["y"] + b["h"]
    ix1, iy1 = max(a["x"], b["x"]), max(a["y"], b["y"])
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    iw, ih = max(0.0, ix2 - ix1), max(0.0, iy2 - iy1)
    inter = iw * ih
    uni = a["w"] * a["h"] + b["w"] * b["h"] - inter
    return inter / uni if uni > 0 else 0.0


def plate_owner_track(
    plate_bbox: dict[str, float],
    candidates: list[tuple[int, dict[str, float]]],
) -> int | None:
    """Assign a physical plate ROI to the vehicle track that best contains it.

    Prefers containment of the plate center, then highest IoU. Prevents plate A
    from being permanently glued onto overlapping vehicle B.
    """
    if not plate_bbox or not candidates:
        return None
    pcx = plate_bbox["x"] + plate_bbox["w"] / 2
    pcy = plate_bbox["y"] + plate_bbox["h"] / 2
    scored: list[tuple[float, float, int]] = []
    for tid, vb in candidates:
        contains = (
            vb["x"] <= pcx <= vb["x"] + vb["w"] and vb["y"] <= pcy <= vb["y"] + vb["h"]
        )
        if not contains:
            continue
        iou = bbox_iou(plate_bbox, vb)
        area = max(1e-6, vb["w"] * vb["h"])
        # Prefer tighter vehicle boxes that still contain the plate
        scored.append((1.0 if contains else 0.0, iou - 0.01 * area, tid))
    if not scored:
        return None
    scored.sort(reverse=True)
    return scored[0][2]


_OCR_EQUIV = str.maketrans({
    "O": "0", "Q": "0", "D": "0",
    "I": "1", "L": "1",
    "Z": "2", "S": "5", "B": "8", "G": "6",
    # CCTV EasyOCR often reads M as Y on Somali plates (Y7A837 → M7A937)
    "Y": "M",
})

# Substitution pairs treated as equal for soft registry distance (unique match only)
_SOFT_PAIRS = {
    ("Y", "M"), ("M", "Y"),
    ("8", "9"), ("9", "8"),
    ("0", "O"), ("O", "0"),
    ("0", "Q"), ("Q", "0"),
    ("0", "D"), ("D", "0"),
    ("1", "I"), ("I", "1"),
    ("1", "L"), ("L", "1"),
    ("5", "S"), ("S", "5"),
    ("2", "Z"), ("Z", "2"),
    ("8", "B"), ("B", "8"),
    ("6", "G"), ("G", "6"),
}


def _ocr_key(text: str) -> str:
    return normalize_plate(text).translate(_OCR_EQUIV)


def _levenshtein(a: str, b: str) -> int:
    if a == b:
        return 0
    if not a:
        return len(b)
    if not b:
        return len(a)
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (0 if ca == cb else 1)))
        prev = cur
    return prev[-1]


def _soft_levenshtein(a: str, b: str) -> float:
    """Levenshtein where common OCR confusions (Y/M, 8/9, …) cost 0."""
    if a == b:
        return 0.0
    if not a:
        return float(len(b))
    if not b:
        return float(len(a))
    prev = [float(i) for i in range(len(b) + 1)]
    for i, ca in enumerate(a, 1):
        cur = [float(i)]
        for j, cb in enumerate(b, 1):
            sub = 0.0 if ca == cb or (ca, cb) in _SOFT_PAIRS else 1.0
            cur.append(min(prev[j] + 1.0, cur[j - 1] + 1.0, prev[j - 1] + sub))
        prev = cur
    return prev[-1]


def _hard_digit_mismatches(a: str, b: str) -> int:
    """Count digit↔digit substitutions that are not known OCR confusions (8↔9)."""
    n = 0
    for ca, cb in zip(a, b):
        if ca == cb or (ca, cb) in _SOFT_PAIRS:
            continue
        if ca.isdigit() and cb.isdigit():
            n += 1
    return n


def resolve_ocr_against_registry(ocr_raw: str, registry: list[str]) -> str | None:
    """Unique registry reconciliation only — never invent a plate not in the registry."""
    ocr = normalize_plate(ocr_raw)
    if len(ocr) < 4 or not registry:
        return None
    regs = sorted({normalize_plate(p) for p in registry if len(normalize_plate(p)) >= 4})
    if ocr in regs:
        return ocr
    # Y7A837 → M7A937 via Y→M keying
    ocr_k = _ocr_key(ocr)
    if ocr_k in regs:
        return ocr_k
    key_hits = [p for p in regs if _ocr_key(p) == ocr_k]
    if len(key_hits) == 1:
        return key_hits[0]
    # Unique registry plate embedded in OCR junk (TMM68801P → M68801)
    embedded = [
        p
        for p in regs
        if len(p) >= 5 and (p in ocr or _ocr_key(p) in ocr_k)
    ]
    if len(embedded) == 1:
        return embedded[0]
    scored: list[tuple[float, int, int, str]] = []
    for plate in regs:
        pk = _ocr_key(plate)
        hard = min(_levenshtein(ocr_k, pk), _levenshtein(ocr, plate))
        soft = min(_soft_levenshtein(ocr_k, pk), _soft_levenshtein(ocr, plate))
        dist = min(float(hard), soft)
        len_diff = abs(len(plate) - len(ocr))
        prefix = 0
        for a, b in zip(ocr_k, pk):
            if a != b and (a, b) not in _SOFT_PAIRS:
                break
            prefix += 1
        if len_diff > 1:
            continue
        # Never map a different plate like M74517/M7A517 → M7A937 via 2 digit swaps
        digit_hard = min(_hard_digit_mismatches(ocr, plate), _hard_digit_mismatches(ocr_k, pk))
        if dist <= 1.0:
            ok = True
        elif dist <= 2.0 and len_diff == 0 and digit_hard == 0 and prefix >= 2 and len(ocr) >= 5:
            # Letter/glyph noise only (A15JZO ≈ AI5370), not two wrong digits
            ok = True
        else:
            ok = False
        if ok:
            scored.append((dist, len_diff, -prefix, plate))
    if not scored:
        return None
    scored.sort()
    best = scored[0]
    if sum(1 for s in scored if s[0] == best[0]) != 1:
        return None
    return best[3]


def majority_plates(
    votes: dict[int, list[tuple[str, float]]],
    registry: list[str] | None = None,
) -> dict[int, dict[str, Any]]:
    registry = registry or []
    out: dict[int, dict[str, Any]] = {}
    for tid, items in votes.items():
        # Drop empty sentinel votes used to mark "OCR attempted, no read"
        items = [(t, c) for t, c in items if t]
        if not items:
            continue
        texts = [t for t, _ in items]
        counts = Counter(texts)
        # Prefer a unique registry-verified reading over raw majority garbage
        resolved_votes: Counter[str] = Counter()
        for text, conf in items:
            hit = resolve_ocr_against_registry(text, registry)
            if hit:
                resolved_votes[hit] += max(1, int(conf * 10))
        if resolved_votes:
            plate = resolved_votes.most_common(1)[0][0]
            confs = [c for t, c in items if resolve_ocr_against_registry(t, registry) == plate]
            out[tid] = {
                "plate": format_plate(plate),
                "confidence": float(sum(confs) / max(1, len(confs))),
                "votes": len(items),
                "candidates": dict(counts),
                "registry_resolved": True,
            }
            continue
        top_n = counts.most_common(1)[0][1]
        cands = [t for t, c in counts.items() if c == top_n]
        plate = max(cands, key=len)
        confs = [c for t, c in items if t == plate]
        out[tid] = {
            "plate": plate,
            "confidence": float(sum(confs) / max(1, len(confs))),
            "votes": len(items),
            "candidates": dict(counts),
            "registry_resolved": False,
        }
    return out
