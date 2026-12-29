"""Plate OCR with OpenCV for phone screens, glare, shadow, and far plates.

Focuses on the plate NUMBER band (skips green header) and recovers digits
that glare often turns into letters (3→I, 1→I, 0→O → “MILI” junk).
Does NOT invent plates from faces.
"""

from __future__ import annotations

import itertools
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

# Structured spans only — NEVER a bare [A-Z0-9]{5,10} (that matches face noise like T1AE57A)
PLATE_SPAN = re.compile(
    r"(?:[A-Z]{1,4}[\- ]?\d{2,6}[A-Z]{0,2}|\d{2,6}[\- ]?[A-Z]{1,4}|[A-Z]\d[A-Z]\d{2,4}|[A-Z]{1,3}\d{2,6})"
)

# Minimum OCR confidence — face/skin texture often invents high-entropy junk below this
MIN_OCR_CONF = 0.78

# Only highly ambiguous digit→letter swaps (do NOT map L/A — invents fake plates from "MILI")
CONFUSION_MAP = {
    "I": "1",
    "|": "1",
    "O": "0",
    "Q": "0",
    "S": "5",
    "B": "8",
    "Z": "2",
}


@dataclass
class PlateRead:
    plate: str
    ocr_confidence: float
    source: str
    note: str
    debug: dict[str, Any]
    # Real detector confidence when the learned plate detector found the plate; None when not measured.
    detection_confidence: float | None = None


@dataclass
class PlateDetection:
    """One plate lock in a multi-car frame (bbox normalized 0–1)."""

    plate: str
    ocr_confidence: float
    bbox: dict[str, float]  # x, y, w, h in [0,1]
    source: str = "live"
    note: str = ""
    # Which detector located the plate, and its real confidence (None = not measured, e.g. heuristic).
    detector: str = "heuristic"
    detection_confidence: float | None = None
    # Learned path only: exactly what OCR returned, kept apart from the normalised candidate.
    raw_text: str | None = None
    raw_lines: list[dict[str, Any]] | None = None
    format_status: str | None = None
    normalized_full: str | None = None      # whole OCR reading, normalized (plate is the parsed candidate)
    header_text: str | None = None          # text separated as a header by layout, verbatim
    parse_status: str | None = None         # see plate_ocr.parse_layout
    review_reasons: list[str] = field(default_factory=list)


def _clamp01(v: float) -> float:
    return max(0.0, min(1.0, float(v)))


def _norm_bbox(x: float, y: float, w: float, h: float, fw: int, fh: int) -> dict[str, float]:
    return {
        "x": _clamp01(x / max(fw, 1)),
        "y": _clamp01(y / max(fh, 1)),
        "w": _clamp01(w / max(fw, 1)),
        "h": _clamp01(h / max(fh, 1)),
    }


def _iou(a: dict[str, float], b: dict[str, float]) -> float:
    ax2, ay2 = a["x"] + a["w"], a["y"] + a["h"]
    bx2, by2 = b["x"] + b["w"], b["y"] + b["h"]
    ix1, iy1 = max(a["x"], b["x"]), max(a["y"], b["y"])
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    iw, ih = max(0.0, ix2 - ix1), max(0.0, iy2 - iy1)
    inter = iw * ih
    if inter <= 0:
        return 0.0
    union = a["w"] * a["h"] + b["w"] * b["h"] - inter
    return inter / union if union > 0 else 0.0


def _merge_detections(hits: list[PlateDetection], iou_thresh: float = 0.35) -> list[PlateDetection]:
    """Keep strongest plate per spatial cluster; allow distinct plates side-by-side."""
    ordered = sorted(hits, key=lambda d: d.ocr_confidence, reverse=True)
    kept: list[PlateDetection] = []
    for hit in ordered:
        collide = False
        for prev in kept:
            same_plate = _normalize(hit.plate) == _normalize(prev.plate)
            close = _iou(hit.bbox, prev.bbox) >= iou_thresh
            if close or same_plate:
                collide = True
                break
        if not collide:
            kept.append(hit)
    return kept[:6]


def _normalize(raw: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", (raw or "").upper())


def _char_runs(plate: str) -> list[str]:
    """Letter/digit runs — face OCR junk like T1AE57A has too many flips."""
    if not plate:
        return []
    runs: list[str] = [plate[0]]
    for ch in plate[1:]:
        prev = runs[-1][-1]
        if ch.isalpha() == prev.isalpha():
            runs[-1] += ch
        else:
            runs.append(ch)
    return runs


def _looks_like_plate(plate: str) -> bool:
    if not (5 <= len(plate) <= 10):
        return False
    letters = sum(ch.isalpha() for ch in plate)
    digits = sum(ch.isdigit() for ch in plate)
    if letters < 1 or digits < 2:
        return False
    if re.search(r"(.)\1{3,}", plate):
        return False
    # Classic Somali / ministry styles: MGD4821, BN2290, SO10021
    if re.fullmatch(r"[A-Z]{1,4}\d{2,6}[A-Z]{0,2}", plate):
        return True
    if re.fullmatch(r"\d{2,6}[A-Z]{1,4}", plate):
        return True
    # Tight mixed form only (M3L91) — reject chaotic face junk (T1AE57A)
    if re.fullmatch(r"[A-Z]\d[A-Z]\d{2,4}", plate):
        return True
    runs = _char_runs(plate)
    if len(runs) > 4:
        return False
    letter_runs = sum(1 for r in runs if r[0].isalpha())
    digit_runs = sum(1 for r in runs if r[0].isdigit())
    if letter_runs > 2 or digit_runs > 2:
        return False
    return False


def _digit_repair_variants(token: str) -> set[str]:
    """Light I/O/S fixes only when the token already contains real digits from OCR."""
    token = _normalize(token)
    out = {token}
    if not token or len(token) > 10:
        return out
    # Never fabricate a full plate from letter-only ghosts like "MILI"
    if not any(ch.isdigit() for ch in token):
        return out

    idxs = [i for i, ch in enumerate(token) if ch in CONFUSION_MAP]
    if len(idxs) > 3:
        idxs = idxs[:3]
    for r in range(1, len(idxs) + 1):
        for combo in itertools.combinations(idxs, r):
            chars = list(token)
            for i in combo:
                chars[i] = CONFUSION_MAP[chars[i]]
            out.add("".join(chars))
    return {p for p in out if p}


def _score_plate(plate: str, conf: float) -> float:
    score = float(conf)
    if re.fullmatch(r"[A-Z]{2,3}\d{3,5}", plate):
        score += 0.18
    elif re.fullmatch(r"[A-Z]{1,4}\d{2,6}[A-Z]{0,2}", plate):
        score += 0.12
    elif re.fullmatch(r"[A-Z]\d[A-Z]\d{2,4}", plate):
        score += 0.1
    elif re.fullmatch(r"[A-Z]+\d+", plate):
        score += 0.04
    runs = len(_char_runs(plate))
    if runs >= 5:
        score -= 0.4
    elif runs == 4:
        score -= 0.05
    digits = sum(ch.isdigit() for ch in plate)
    score += min(0.12, digits * 0.025)
    score += min(0.08, len(plate) * 0.008)
    return score


def _pick_plate(texts: list[tuple[str, float]]) -> tuple[str, float] | None:
    # Require that OCR actually saw at least one digit somewhere — no inventing from "MILI"
    if not any(any(ch.isdigit() for ch in (t[0] or "")) for t in texts):
        return None

    tallies: dict[str, list[float]] = {}
    for text, conf in texts:
        if conf < MIN_OCR_CONF * 0.85:
            continue
        upper = re.sub(r"[^A-Z0-9\s\-]", " ", (text or "").upper())
        seeds: set[str] = set()
        tokens = [t for t in re.split(r"[\s\-]+", upper) if t]
        # Whole tokens only — never carve AE57A out of face junk T1AE57A
        for token in tokens:
            n = _normalize(token)
            if n and _looks_like_plate(n):
                seeds.add(n)
        if len(tokens) >= 2:
            joined_bits = _normalize("".join(tokens))
            if _looks_like_plate(joined_bits):
                seeds.add(joined_bits)
        joined = _normalize(upper)
        if joined and _looks_like_plate(joined):
            seeds.add(joined)
        # Anchored span on the FULL line only (no mid-string carve)
        if joined:
            for match in PLATE_SPAN.finditer(upper):
                n = _normalize(match.group(0))
                if n == joined and _looks_like_plate(n):
                    seeds.add(n)

        candidates: set[str] = set()
        for seed in seeds:
            for variant in _digit_repair_variants(seed):
                if _looks_like_plate(variant):
                    candidates.add(variant)

        for plate in candidates:
            if not _looks_like_plate(plate):
                continue
            score = _score_plate(plate, conf)
            if score < MIN_OCR_CONF:
                continue
            tallies.setdefault(plate, []).append(score)

    if not tallies:
        return None

    # Fold short partials into longer parents that contain them (M3L9 → M3L91)
    plates = sorted(tallies.keys(), key=len)
    for short in plates:
        for long in plates:
            if short == long or len(long) <= len(short):
                continue
            if short in long and len(long) - len(short) <= 2:
                tallies[long].extend(tallies[short][:2])

    best: tuple[str, float] | None = None
    for plate, scores in tallies.items():
        votes = len(scores)
        score = max(scores) + min(0.28, (votes - 1) * 0.07)
        if score < MIN_OCR_CONF:
            continue
        if not best or score > best[1] or (abs(score - best[1]) < 1e-6 and len(plate) > len(best[0])):
            best = (plate, score)
    return (best[0], min(0.99, best[1])) if best else None


def _reject_face_or_blank(image: Any) -> str | None:
    """Skip OCR when the guide is mostly skin / blank — stops face→fake-plate invention."""
    import cv2
    import numpy as np

    if image is None or image.size == 0:
        return "empty frame"
    h, w = image.shape[:2]
    if h < 24 or w < 40:
        return "frame too small"

    if len(image.shape) == 3:
        hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV)
        # Broad skin band (works across common lighting)
        skin = cv2.inRange(hsv, (0, 30, 50), (25, 180, 255))
        skin2 = cv2.inRange(hsv, (160, 30, 50), (180, 180, 255))
        skin_ratio = float(np.count_nonzero(cv2.bitwise_or(skin, skin2))) / float(h * w)
        if skin_ratio > 0.38:
            return f"face/skin dominant ({skin_ratio:.0%})"

    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if len(image.shape) == 3 else image
    edges = cv2.Canny(gray, 70, 160)
    edge_density = float(edges.mean()) / 255.0
    # Soft faces / empty dark frames lack plate-like glyph edges
    if edge_density < 0.012:
        return f"no plate edges ({edge_density:.3f})"
    return None


def _find_screen_roi(image: Any) -> Any:
    """Crop to the bright phone-screen region when present."""
    import cv2
    import numpy as np

    h, w = image.shape[:2]
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if len(image.shape) == 3 else image
    blur = cv2.GaussianBlur(gray, (5, 5), 0)
    p80 = float(np.percentile(blur, 80))
    thresh_val = max(155, min(220, int(p80)))
    _, mask = cv2.threshold(blur, thresh_val, 255, cv2.THRESH_BINARY)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (9, 9)))
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5)))
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return image
    contour = max(contours, key=cv2.contourArea)
    if cv2.contourArea(contour) < (h * w) * 0.04:
        return image
    x, y, bw, bh = cv2.boundingRect(contour)
    pad_x, pad_y = int(bw * 0.03), int(bh * 0.03)
    x0, y0 = max(0, x - pad_x), max(0, y - pad_y)
    x1, y1 = min(w, x + bw + pad_x), min(h, y + bh + pad_y)
    crop = image[y0:y1, x0:x1]
    return crop if crop.size else image


def _crop_number_band(image: Any) -> Any:
    """Drop green SOMALIA header — keep the large plate number glyphs."""
    import cv2
    import numpy as np

    h, w = image.shape[:2]
    if h < 40:
        return image

    y0 = int(h * 0.28)
    # If a green banner exists, start the crop just below it
    if len(image.shape) == 3:
        hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV)
        green = cv2.inRange(hsv, (35, 40, 40), (95, 255, 255))
        rows = np.where(green.sum(axis=1) > w * 0.15)[0]
        if len(rows):
            y0 = min(h - 20, int(rows.max()) + 4)

    y1 = int(h * 0.95)
    x0 = int(w * 0.05)
    x1 = int(w * 0.95)
    if y1 <= y0 + 10:
        y0, y1 = int(h * 0.3), int(h * 0.95)
    band = image[y0:y1, x0:x1]
    return band if band.size else image


def _scale_for_ocr(src: Any, target: int = 480) -> Any:
    import cv2

    h, w = src.shape[:2]
    long_edge = max(h, w)
    if long_edge <= 0:
        return src
    if long_edge < target:
        scale = target / long_edge
    elif long_edge > target * 1.35:
        scale = target / long_edge
    else:
        return src
    return cv2.resize(src, None, fx=scale, fy=scale, interpolation=cv2.INTER_LINEAR)


def _band_variants(band: Any, tag: str = "band") -> list[tuple[str, Any]]:
    """Cheap glare/shadow variants for one crop (live-speed)."""
    import cv2
    import numpy as np

    scaled = _scale_for_ocr(band, 480)
    gray = cv2.cvtColor(scaled, cv2.COLOR_BGR2GRAY) if len(scaled.shape) == 3 else scaled.copy()
    k = cv2.getStructuringElement(cv2.MORPH_RECT, (15, 15))
    blackhat = cv2.morphologyEx(gray, cv2.MORPH_BLACKHAT, k)
    ink = cv2.normalize(blackhat, None, 0, 255, cv2.NORM_MINMAX).astype(np.uint8)
    ink_inv = cv2.bitwise_not(ink)
    clahe = cv2.createCLAHE(clipLimit=3.0, tileGridSize=(8, 8))
    sharp = clahe.apply(gray)
    color = scaled if len(scaled.shape) == 3 else cv2.cvtColor(scaled, cv2.COLOR_GRAY2BGR)
    return [
        (f"{tag}_color", color),
        (f"{tag}_ink", ink_inv),
        (f"{tag}_sharp", sharp),
    ]


def _preprocess_variants_fast(image: Any) -> list[tuple[str, Any]]:
    """Live-speed variants: color first, then ink/sharp only if needed by OCR loop."""
    if image is None:
        return []
    screen = _find_screen_roi(image)
    band = _crop_number_band(screen)
    # Prefer smaller long-edge for CPU RapidOCR (crossing-car latency)
    scaled_band = _scale_for_ocr(band, 400)
    return _band_variants(scaled_band, "band")


def _preprocess_variants(image: Any) -> list[tuple[str, Any]]:
    """Full glare suite (slower) — used only when fast path misses."""
    import cv2
    import numpy as np

    if image is None:
        return []

    screen = _find_screen_roi(image)
    band = _crop_number_band(screen)
    out: list[tuple[str, Any]] = []

    for tag, src in (("band", band), ("screen", screen)):
        scaled = _scale_for_ocr(src, 560)
        gray = cv2.cvtColor(scaled, cv2.COLOR_BGR2GRAY) if len(scaled.shape) == 3 else scaled.copy()

        k = cv2.getStructuringElement(cv2.MORPH_RECT, (18, 18))
        blackhat = cv2.morphologyEx(gray, cv2.MORPH_BLACKHAT, k)
        ink = cv2.normalize(blackhat, None, 0, 255, cv2.NORM_MINMAX).astype(np.uint8)
        ink_inv = cv2.bitwise_not(ink)

        clahe = cv2.createCLAHE(clipLimit=3.5, tileGridSize=(8, 8))
        eq = clahe.apply(gray)
        g = eq.astype(np.float32)
        p99 = float(np.percentile(g, 99))
        if p99 > 230:
            g = np.clip(g, 0, p99) * (245.0 / p99)
        eq2 = np.clip(g, 0, 255).astype(np.uint8)
        sharp = cv2.addWeighted(eq2, 1.6, cv2.GaussianBlur(eq2, (0, 0), 1.2), -0.6, 0)

        otsu = cv2.threshold(sharp, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)[1]
        otsu_inv = cv2.bitwise_not(otsu)
        adaptive = cv2.adaptiveThreshold(
            sharp, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, 31, 7
        )

        color = scaled if len(scaled.shape) == 3 else cv2.cvtColor(scaled, cv2.COLOR_GRAY2BGR)
        out.extend(
            [
                (f"{tag}_color", color),
                (f"{tag}_ink", ink_inv),
                (f"{tag}_sharp", sharp),
                (f"{tag}_otsu", otsu),
                (f"{tag}_otsu_inv", otsu_inv),
                (f"{tag}_adapt", adaptive),
            ]
        )

    return out


def _ocr_rapid(images: list[tuple[str, Any]], early_exit: bool = True) -> list[tuple[str, float]]:
    from rapidocr_onnxruntime import RapidOCR  # type: ignore
    import cv2
    import threading

    lock = getattr(_ocr_rapid, "_lock", None)
    if lock is None:
        lock = threading.Lock()
        _ocr_rapid._lock = lock  # type: ignore[attr-defined]

    with lock:
        engine = getattr(_ocr_rapid, "_engine", None)
        if engine is None:
            engine = RapidOCR()
            _ocr_rapid._engine = engine  # type: ignore[attr-defined]

        hits: list[tuple[str, float]] = []
        for _name, img in images:
            bgr = img if len(img.shape) == 3 else cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
            # Guide crop is already the plate ROI — skip det/cls (2s → ~40ms on CPU)
            try:
                result, _ = engine(bgr, use_det=False, use_cls=False)
            except TypeError:
                result, _ = engine(bgr)

            line_bits: list[str] = []
            for row in result or []:
                try:
                    # det-on: [box, text, score] · det-off: [text, score]
                    if isinstance(row, (list, tuple)) and len(row) >= 2 and isinstance(row[0], str):
                        text = str(row[0]).strip()
                        score = float(row[1])
                    else:
                        text = str(row[1]).strip()
                        score = float(row[2])
                    if text:
                        hits.append((text, score))
                        line_bits.append(text)
                except Exception:
                    continue
            # Concatenate line fragments so "M3"+"L91" → "M3L91"
            if len(line_bits) >= 2:
                hits.append(("".join(line_bits), 0.55))
                hits.append((" ".join(line_bits), 0.55))
            # Crossing-car speed: stop once a plate-shaped hit is already good
            if early_exit and hits:
                picked = _pick_plate(hits)
                if picked and picked[1] >= 0.65:
                    return hits
        return hits


def _ocr_paddle(images: list[tuple[str, Any]]) -> list[tuple[str, float]]:
    from paddleocr import PaddleOCR  # type: ignore
    import cv2

    ocr = getattr(_ocr_paddle, "_engine", None)
    if ocr is None:
        ocr = PaddleOCR(use_angle_cls=True, lang="en", show_log=False)
        _ocr_paddle._engine = ocr  # type: ignore[attr-defined]

    hits: list[tuple[str, float]] = []
    for _name, img in images:
        bgr = img if len(img.shape) == 3 else cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
        out = ocr.ocr(bgr, cls=True)
        for line in out or []:
            for item in line or []:
                try:
                    hits.append((str(item[1][0]), float(item[1][1])))
                except Exception:
                    continue
    return hits


def _ocr_tesseract(images: list[tuple[str, Any]]) -> list[tuple[str, float]]:
    import pytesseract  # type: ignore
    from pytesseract import Output  # type: ignore

    hits: list[tuple[str, float]] = []
    configs = [
        "--oem 3 --psm 7 -c tessedit_char_whitelist=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-",
        "--oem 3 --psm 8 -c tessedit_char_whitelist=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-",
        "--oem 3 --psm 13 -c tessedit_char_whitelist=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-",
    ]
    for _name, img in images[:8]:
        for config in configs:
            data = pytesseract.image_to_data(img, config=config, output_type=Output.DICT)
            n = len(data.get("text", []))
            for i in range(n):
                text = (data["text"][i] or "").strip()
                try:
                    conf = float(data["conf"][i])
                except Exception:
                    conf = -1
                if text and conf >= 0:
                    hits.append((text, conf / 100.0))
            line = pytesseract.image_to_string(img, config=config).strip()
            if line:
                hits.append((line, 0.6))
    return hits


def _scale_long_edge(image: Any, target: int = 720) -> tuple[Any, float]:
    """Downscale for multi-car detect; returns (scaled, scale_factor relative to original)."""
    import cv2

    h, w = image.shape[:2]
    long_edge = max(h, w)
    if long_edge <= target:
        return image, 1.0
    scale = target / float(long_edge)
    out = cv2.resize(image, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    return out, scale


def _opencv_plate_rois(image: Any, max_rois: int = 8) -> list[tuple[int, int, int, int]]:
    """Fast morphological plate proposals (no neural det) for multi-car frames."""
    import cv2
    import numpy as np

    h, w = image.shape[:2]
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if len(image.shape) == 3 else image
    blur = cv2.bilateralFilter(gray, 7, 40, 40)
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (17, 5))
    blackhat = cv2.morphologyEx(blur, cv2.MORPH_BLACKHAT, kernel)
    grad = cv2.Sobel(blackhat, cv2.CV_16S, 1, 0, ksize=3)
    grad = cv2.convertScaleAbs(grad)
    _, thresh = cv2.threshold(grad, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    thresh = cv2.morphologyEx(thresh, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (15, 3)))
    thresh = cv2.morphologyEx(thresh, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3)))
    contours, _ = cv2.findContours(thresh, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

    rois: list[tuple[float, int, int, int, int]] = []
    area_frame = float(h * w)
    for contour in contours:
        x, y, bw, bh = cv2.boundingRect(contour)
        if bw < 40 or bh < 12:
            continue
        aspect = bw / float(max(bh, 1))
        if aspect < 1.8 or aspect > 7.5:
            continue
        area = float(bw * bh)
        if area < area_frame * 0.0015 or area > area_frame * 0.18:
            continue
        # Prefer mid/lower frame (plates sit on vehicles, not sky)
        y_bias = 1.0 + max(0.0, (y + bh * 0.5) / h - 0.25) * 0.35
        score = area * y_bias * min(aspect, 4.5)
        pad_x, pad_y = int(bw * 0.08), int(bh * 0.25)
        x0 = max(0, x - pad_x)
        y0 = max(0, y - pad_y)
        x1 = min(w, x + bw + pad_x)
        y1 = min(h, y + bh + pad_y)
        rois.append((score, x0, y0, x1 - x0, y1 - y0))

    rois.sort(key=lambda r: r[0], reverse=True)
    return [(x, y, bw, bh) for _, x, y, bw, bh in rois[:max_rois]]


def _ocr_rapid_detect(image: Any) -> list[tuple[str, float, tuple[int, int, int, int]]]:
    """One-shot RapidOCR with text detection — multiple plate boxes in a scene."""
    from rapidocr_onnxruntime import RapidOCR  # type: ignore
    import cv2
    import threading
    import numpy as np

    # Its own engine and lock, so a quick crop read never waits behind a whole-frame search
    lock = getattr(_ocr_rapid_detect, "_lock", None)
    if lock is None:
        lock = _ocr_rapid_detect._lock = threading.Lock()  # type: ignore[attr-defined]

    with lock:
        engine = getattr(_ocr_rapid_detect, "_engine", None)
        if engine is None:
            # The default enlarges a 640x360 frame to 1308x736; capping at 640 is about 3x faster
            engine = RapidOCR(det_limit_type="max", det_limit_side_len=640)
            _ocr_rapid_detect._engine = engine  # type: ignore[attr-defined]

        bgr = image if len(image.shape) == 3 else cv2.cvtColor(image, cv2.COLOR_GRAY2BGR)
        try:
            result, _ = engine(bgr, use_det=True, use_cls=False)
        except TypeError:
            result, _ = engine(bgr)

        hits: list[tuple[str, float, tuple[int, int, int, int]]] = []
        for row in result or []:
            try:
                # det-on: [box(4pts), text, score]
                if not (isinstance(row, (list, tuple)) and len(row) >= 3):
                    continue
                box, text, score = row[0], str(row[1]).strip(), float(row[2])
                if not text:
                    continue
                pts = np.asarray(box, dtype=np.float32)
                x0, y0 = float(pts[:, 0].min()), float(pts[:, 1].min())
                x1, y1 = float(pts[:, 0].max()), float(pts[:, 1].max())
                bw, bh = max(1.0, x1 - x0), max(1.0, y1 - y0)
                # Expand slightly so digits aren't clipped
                pad_x, pad_y = bw * 0.12, bh * 0.35
                xi = max(0, int(x0 - pad_x))
                yi = max(0, int(y0 - pad_y))
                wi = int(bw + 2 * pad_x)
                hi = int(bh + 2 * pad_y)
                hits.append((text, score, (xi, yi, wi, hi)))
            except Exception:
                continue
        return hits


def _read_roi_plate(crop: Any) -> tuple[str, float] | None:
    """Recognition-only OCR on a plate ROI (high speed)."""
    reject = _reject_face_or_blank(crop)
    if reject:
        return None
    variants = _preprocess_variants_fast(crop)
    if not variants:
        return None
    texts = _ocr_rapid(variants[:1], early_exit=True)
    picked = _pick_plate(texts) if texts else None
    if not picked and len(variants) > 1:
        more = _ocr_rapid(variants[1:], early_exit=True)
        texts = texts + more
        picked = _pick_plate(texts) if texts else None
    return picked


def read_plate_crop(image: Any) -> tuple[list[PlateDetection], dict[str, Any]]:
    """Recognition only, for a crop the caller already located (tens of ms, no text detector)."""
    debug: dict[str, Any] = {"opencv": True, "mode": "crop", "engine": "rapidocr"}
    reject = _reject_face_or_blank(image)
    if reject:
        debug["rejected"] = reject
        return [], debug

    # Cheapest first: the crop as sent, then the bright panel, then below any header strip
    seen: list[tuple[str, float]] = []
    picked = None
    for build in (lambda: image, lambda: _find_screen_roi(image), lambda: _crop_number_band(_find_screen_roi(image))):
        seen += _ocr_rapid([("crop", build())], early_exit=True)
        picked = _pick_plate(seen) if seen else None
        if picked:
            break
    debug["raw"] = " | ".join(t[0] for t in seen[:6])[:200]
    if not picked:
        return [], debug
    plate, conf = picked
    return [PlateDetection(plate=plate, ocr_confidence=conf, bbox={"x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}, note="crop")], debug


def _learned_plate_pass(image: Any) -> tuple[list[PlateDetection], dict[str, Any]]:
    """Learned (ONNX YOLO11n) plate localisation, then recognition-only OCR on each crop.

    Status values (never a fabricated plate, never a simulated success, never "unregistered"):
      plate_read         >= 1 plate located and read with OCR confidence >= the review threshold
      low_confidence_ocr plate(s) located and text read, but every reading is below the review threshold
      ocr_failed         plate(s) located, OCR ran and returned no text
      ocr_unavailable    plate(s) located, but the OCR engine is not installed / could not run
      no_plate           inference ran and found no plate. This is NOT evidence of an unregistered vehicle
      model_unavailable  model file / onnxruntime missing or unloadable
      inference_error    the model loaded but running/decoding failed
      invalid_input      the image was not a usable uint8 image
    Raw OCR text is kept as read; the normalised candidate is separate and is not forced into any format.
    """
    import plate_detector as pdet

    det = pdet.get_detector()
    info: dict[str, Any] = {
        "engine": "onnx-yolo11n-plate", "conf": det.conf, "iou": det.iou, "thresholdsValidated": False,
        "status": "", "boxes": [], "ocr": "not_run", "used": "learned-onnx",
    }
    fh, fw = image.shape[:2] if getattr(image, "ndim", 0) >= 2 else (0, 0)
    try:
        boxes = det.detect(image)
    except pdet.PlateModelUnavailable as exc:
        info.update(status="model_unavailable", error=str(exc)[:200]); return [], info
    except pdet.PlateInferenceError as exc:
        info.update(status="inference_error", error=str(exc)[:200]); return [], info
    except ValueError as exc:
        info.update(status="invalid_input", error=str(exc)[:200]); return [], info
    info["inferenceMs"] = round(det.last_ms, 1) if det.last_ms is not None else None
    if not boxes:
        info["status"] = "no_plate"
        return [], info

    import plate_ocr

    detections: list[PlateDetection] = []
    states: list[str] = []
    pdet_review = plate_ocr.review_detection_confidence()
    for box in boxes:
        crop = pdet.crop_plate(image, box)
        entry: dict[str, Any] = {"bbox": box.to_norm(fw, fh), "detectionConfidence": round(box.confidence, 4),
                                 "rawText": None, "rawLines": [], "normalized": "", "ocrConfidence": None,
                                 "ocrStatus": "no_crop", "formatStatus": "none", "reviewReasons": []}
        res = plate_ocr.read_plate_crop(crop) if crop is not None else plate_ocr.PlateOcr(status="error", error="empty crop")
        states.append(res.status)
        entry.update(ocrStatus=res.status, rawText=res.raw_text, rawLines=res.lines, normalized=res.normalized,
                     candidate=res.candidate, headerText=res.header_text, parseStatus=res.parse_status,
                     ocrConfidence=res.confidence, formatStatus=res.format_status, reviewReasons=list(res.review_reasons),
                     ocrVariant=res.variant)
        if res.error:
            entry["ocrError"] = res.error
        if res.status == "text_read":
            reasons = list(res.review_reasons)
            if box.confidence < pdet_review:
                reasons.append("low_detection_confidence")
            entry["reviewReasons"] = reasons
            detections.append(PlateDetection(
                plate=res.candidate or res.normalized, ocr_confidence=float(res.confidence), bbox=box.to_norm(fw, fh), note="learned-det",
                normalized_full=res.normalized, header_text=res.header_text, parse_status=res.parse_status,
                detector="learned-onnx", detection_confidence=box.confidence, raw_text=res.raw_text,
                raw_lines=res.lines, format_status=res.format_status, review_reasons=reasons))
        info["boxes"].append(entry)
    if detections:
        threshold = plate_ocr.review_confidence()
        info["status"] = "plate_read" if any(d.ocr_confidence >= threshold for d in detections) else "low_confidence_ocr"
        info["ocr"] = "ok"
    elif states and all(st == "unavailable" for st in states):
        info["status"], info["ocr"] = "ocr_unavailable", "unavailable"
    else:
        info["status"], info["ocr"] = "ocr_failed", ("error" if "error" in states else "no_text")
    return detections, info


def summarize_result(detections: list[PlateDetection], debug: dict[str, Any]) -> dict[str, Any]:
    """Flat, additive summary the HTTP servers attach to a response. Contains only values that were measured."""
    pd_info = debug.get("plateDetector") or {}
    status = pd_info.get("status")
    top = detections[0] if detections else None
    detector = debug.get("detector") or "heuristic"
    reasons = list(top.review_reasons) if top else []
    if status in (None, "disabled"):
        status = "plate_read_heuristic" if top else "no_plate_heuristic"
    if detector == "heuristic" and top and "heuristic_detector" not in reasons:
        reasons.append("heuristic_detector")
    needs_review = bool(reasons) or status in {"low_confidence_ocr", "ocr_failed", "ocr_unavailable"}
    return {
        "detectionStatus": status,
        "detector": detector,
        "rawText": top.raw_text if top else None,
        "normalizedPlate": top.plate if top else "",
        "ocrConfidence": top.ocr_confidence if top else 0.0,
        "detectionConfidence": top.detection_confidence if top else None,
        "manualReview": needs_review,
        "reviewReasons": reasons,
        "systemError": status in {"model_unavailable", "inference_error", "invalid_input"},
        "plateBoxes": pd_info.get("boxes", []),
        "establishesViolation": False,
    }


def read_plates_multi(image: Any, fast: bool = True) -> tuple[list[PlateDetection], dict[str, Any]]:
    """Detect + OCR multiple plates in one frame for live multi-car HUD."""
    import cv2
    import plate_detector as pdet

    fh, fw = image.shape[:2]
    debug: dict[str, Any] = {"opencv": True, "mode": "multi-fast" if fast else "multi-full", "engine": "rapidocr"}
    detections: list[PlateDetection] = []
    raw_bits: list[str] = []

    # Learned detector first. Heuristic output is always labelled and never replaces a learned failure silently.
    mode = pdet.detector_mode()
    if mode == "heuristic":
        debug["plateDetector"] = {"status": "disabled", "used": "heuristic"}
    else:
        learned, info = _learned_plate_pass(image)
        debug["plateDetector"] = info
        if info["status"] == "model_unavailable" and mode == "auto":
            info["used"] = "heuristic"
            info["note"] = "Learned plate model unavailable; the legacy OpenCV heuristic is being used instead."
        elif learned or not (info["status"] in {"no_plate", "ocr_failed"} and pdet.heuristic_fallback_enabled()):
            merged = _merge_detections(learned)
            debug.update(detector="learned-onnx", count=len(merged), engine="onnx+rapidocr")
            return merged, debug
        else:
            info["used"] = "learned-onnx+heuristic-fallback"
    debug["detector"] = "heuristic"

    # Aggressive downscale for live multi-car CPU latency
    work, scale = _scale_long_edge(image, 512 if fast else 800)
    inv = 1.0 / scale if scale > 0 else 1.0

    # 1) Neural text detection — finds multiple plate glyphs across the scene
    try:
        det_hits = _ocr_rapid_detect(work)
        debug["detBoxes"] = len(det_hits)
        for text, score, (x, y, bw, bh) in det_hits:
            raw_bits.append(text)
            aspect = bw / float(max(bh, 1))
            norm = _normalize(text)
            plateish = _looks_like_plate(norm) or (1.6 <= aspect <= 8.0 and any(ch.isdigit() for ch in norm))
            if not plateish:
                continue
            ox, oy = int(x * inv), int(y * inv)
            ow, oh = max(1, int(bw * inv)), max(1, int(bh * inv))
            ox2, oy2 = min(fw, ox + ow), min(fh, oy + oh)
            # Prefer det text — second ROI OCR only for weak / non-plate-shaped hits
            if _looks_like_plate(norm) and score >= 0.52:
                picked = (norm, float(score))
            else:
                crop = work[max(0, y) : min(work.shape[0], y + bh), max(0, x) : min(work.shape[1], x + bw)]
                picked = _read_roi_plate(crop) if crop is not None and getattr(crop, "size", 0) else None
                if not picked and _looks_like_plate(norm) and score >= 0.45:
                    picked = (norm, float(score))
                if not picked:
                    continue
            plate, conf = picked
            detections.append(
                PlateDetection(
                    plate=plate,
                    ocr_confidence=conf,
                    bbox=_norm_bbox(ox, oy, ox2 - ox, oy2 - oy, fw, fh),
                    note="multi-det",
                )
            )
    except Exception as exc:
        debug["detError"] = str(exc)[:120]

    # 2) Morph ROIs only when det found nothing (skip expensive path on hits)
    if not detections:
        try:
            rois = _opencv_plate_rois(work, max_rois=3)
            debug["cvRois"] = len(rois)
            for x, y, bw, bh in rois:
                ox, oy = int(x * inv), int(y * inv)
                ow, oh = max(1, int(bw * inv)), max(1, int(bh * inv))
                ox2, oy2 = min(fw, ox + ow), min(fh, oy + oh)
                crop = work[y : y + bh, x : x + bw]
                if crop is None or not getattr(crop, "size", 0):
                    continue
                cand_bbox = _norm_bbox(ox, oy, ox2 - ox, oy2 - oy, fw, fh)
                picked = _read_roi_plate(crop)
                if not picked:
                    continue
                plate, conf = picked
                detections.append(
                    PlateDetection(
                        plate=plate,
                        ocr_confidence=conf,
                        bbox=cand_bbox,
                        note="multi-cv",
                    )
                )
        except Exception as exc:
            debug["cvError"] = str(exc)[:120]

    # 3) Center-band fallback (phone / single close plate) if scene empty
    if not detections:
        try:
            variants = _preprocess_variants_fast(image)
            texts = _ocr_rapid(variants[:1], early_exit=True) if variants else []
            picked = _pick_plate(texts) if texts else None
            raw_bits.extend(t[0] for t in texts[:6])
            if picked:
                gw, gh = 0.55, 0.18
                detections.append(
                    PlateDetection(
                        plate=picked[0],
                        ocr_confidence=picked[1],
                        bbox={"x": (1 - gw) / 2, "y": 0.42, "w": gw, "h": gh},
                        note="multi-center",
                    )
                )
        except Exception as exc:
            debug["centerError"] = str(exc)[:120]

    merged = _merge_detections(detections)
    debug["raw"] = " | ".join(raw_bits[:12])[:200]
    debug["count"] = len(merged)
    return merged, debug


def _load_image(path: Path) -> Any | None:
    import cv2
    import numpy as np

    image = cv2.imread(str(path))
    if image is None:
        data = Path(path).read_bytes()
        arr = np.frombuffer(data, dtype=np.uint8)
        image = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    return image


def read_plate_from_path(path: Path, fast: bool = True) -> PlateRead:
    try:
        import cv2  # noqa: F401
    except Exception:
        return PlateRead(
            plate="",
            ocr_confidence=0.0,
            source="live",
            note="OpenCV not installed. pip install opencv-python-headless rapidocr-onnxruntime",
            debug={"opencv": False},
        )

    image = _load_image(path)
    if image is None:
        bad = {"opencv": True, "plateDetector": {"status": "invalid_input", "boxes": []}}
        return PlateRead("", 0.0, "live", "Could not decode frame snapshot", {**bad, "summary": summarize_result([], bad)})

    # Face / blank guide → never invent plates like T1AE57A from skin texture
    # (skip whole-frame reject for multi path — skin in corner shouldn't kill cars)
    reject = _reject_face_or_blank(image)
    # Only reject when the *entire* upload is a tight face crop (guide-sized face)
    h, w = image.shape[:2]
    tight = max(h, w) < 520 and min(h, w) / max(h, w, 1) > 0.55
    if reject and tight:
        return PlateRead(
            plate="",
            ocr_confidence=0.0,
            source="live",
            note=f"Ignored non-plate frame ({reject})",
            debug={"opencv": True, "rejected": reject},
        )

    detections, debug = read_plates_multi(image, fast=fast)
    pd_info = debug.get("plateDetector") or {}
    if not detections:
        status = pd_info.get("status") or "n/a"
        return PlateRead(
            plate="",
            ocr_confidence=0.0,
            source="live",
            note=(f"No plate read (detector={debug.get('detector')}, plateDetector status={status}). "
                  "An empty result is not evidence that the vehicle is unregistered. "
                  f"CV saw: {str(debug.get('raw') or 'empty')[:100]}"),
            debug={**debug, "summary": summarize_result([], debug)},
        )

    best = detections[0]
    return PlateRead(
        plate=best.plate,
        ocr_confidence=best.ocr_confidence,
        source="live",
        note=f"CV multi-plate OCR ({debug.get('detector')}/{debug.get('engine')}) — {len(detections)} lock(s).",
        debug={**debug, "detections": [{"plate": d.plate, "ocrConfidence": d.ocr_confidence, "bbox": d.bbox,
                                          "detector": d.detector, "detectionConfidence": d.detection_confidence,
                                          "rawText": d.raw_text, "formatStatus": d.format_status,
                                          "normalizedFull": d.normalized_full, "headerText": d.header_text, "parseStatus": d.parse_status,
                                          "reviewReasons": d.review_reasons} for d in detections],
               "summary": summarize_result(detections, debug)},
        detection_confidence=best.detection_confidence,
    )


def read_plates_from_path(path: Path, fast: bool = True, crop: bool = False) -> tuple[list[PlateDetection], dict[str, Any]]:
    """Public multi-car entry used by the CV HTTP server."""
    try:
        import cv2  # noqa: F401
    except Exception:
        return [], {"opencv": False, "note": "OpenCV not installed"}

    image = _load_image(path)
    if image is None:
        undecodable = {"opencv": True, "note": "Could not decode frame", "plateDetector": {"status": "invalid_input", "boxes": [], "error": "image could not be decoded"}}
        return [], undecodable
    return read_plate_crop(image) if crop else read_plates_multi(image, fast=fast)
