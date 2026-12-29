"""Plate-crop OCR with RapidOCR (ONNX, CPU): raw text, real confidence, conservative review flags.

What this module promises
-------------------------
* ``raw_text`` / ``lines`` are exactly what the OCR engine returned (no repair, no folding).
* ``confidence`` is the OCR engine's own score. With several text lines it is the LOWEST line score
  (the least certain line decides), never a boosted or format-adjusted number.
* ``normalized`` only upper-cases and strips non-alphanumerics, the same lookup normalisation the rest
  of the project uses. Ambiguous letters/digits are NOT folded here; the registry matcher decides that.
* Nothing is forced to look like a plate or to match a registry record. A reading that looks odd is
  kept and flagged for manual review. No Somali registration rules are encoded here.
* Thresholds are provisional, not validated operating points.
"""

from __future__ import annotations

import importlib.util
import os
import re
import threading
from dataclasses import dataclass, field
from typing import Any

import numpy as np

# Letters that can be misread as digits, and digits that can be misread as letters (see plate.ts OCR_EQUIV).
LETTER_LOOKS_LIKE_DIGIT = set("OQDILZSBG")
DIGIT_LOOKS_LIKE_LETTER = set("012568")


def _env_float(name: str, default: float, lo: float, hi: float) -> float:
    try:
        v = float(os.getenv(name, "").strip() or default)
    except ValueError:
        return default
    return min(hi, max(lo, v))


def min_text_score() -> float:
    """Lowest line score the engine may report (below it a line is dropped as noise). PROVISIONAL."""
    return _env_float("PLATE_OCR_MIN_SCORE", 0.2, 0.0, 0.95)


def review_confidence() -> float:
    """Below this the reading is flagged low-confidence. Same env as the backend, PROVISIONAL (0.75 default)."""
    return _env_float("OCR_CONFIDENCE_THRESHOLD", 0.75, 0.0, 1.0)


def review_detection_confidence() -> float:
    return _env_float("PLATE_DET_REVIEW_CONF", 0.5, 0.0, 1.0)


@dataclass
class PlateOcr:
    status: str                      # text_read | no_text | unavailable | error
    lines: list[dict[str, Any]] = field(default_factory=list)   # [{"text", "confidence"}] in reading order
    raw_text: str | None = None      # lines joined by "\n", exactly as read
    confidence: float | None = None  # engine score (lowest line); None when nothing was read
    normalized: str = ""
    format_status: str = "none"      # generic_plausible | unsupported_format | none
    review_reasons: list[str] = field(default_factory=list)
    variant: str | None = None       # which preprocessing variant produced the reading
    error: str | None = None
    # Layout parsing (spatial evidence only). `normalized` is always the whole reading; `candidate` is the registration
    # identifier candidate (equal to `normalized` unless a header was separated by layout). Neither is an identity.
    candidate: str = ""
    header_text: str | None = None   # text separated as a header, kept verbatim (never discarded)
    parse_status: str = "none"       # none | no_header | header_separated | ambiguous_layout | no_identifier_segment | no_geometry


# --------------------------------------------------------------------------- engine

_engine: Any = None
_engine_lock = threading.Lock()


def ocr_available() -> bool:
    return importlib.util.find_spec("rapidocr_onnxruntime") is not None


def get_engine() -> Any:
    """Lazy, shared RapidOCR engine (models ship inside the wheel; nothing is downloaded)."""
    global _engine
    if _engine is not None:
        return _engine
    with _engine_lock:
        if _engine is None:
            from rapidocr_onnxruntime import RapidOCR  # ImportError => caller reports ocr_unavailable
            # det_limit_type="max": never enlarge a small plate crop to the default 736 px minimum side
            # (that made each crop cost seconds on a 2-core CPU); only shrink if it is larger than the cap.
            _engine = RapidOCR(text_score=min_text_score(), det_limit_type="max", det_limit_side_len=480)
        return _engine


# --------------------------------------------------------------------------- preprocessing

def preprocess_variants(crop: np.ndarray) -> list[tuple[str, np.ndarray]]:
    """Light, deterministic variants: upscale small crops with a border, then a contrast-enhanced copy."""
    import cv2

    bgr = crop if crop.ndim == 3 else cv2.cvtColor(crop, cv2.COLOR_GRAY2BGR)
    h, w = bgr.shape[:2]
    scale = min(6.0, max(1.0, 224.0 / max(1, w), 64.0 / max(1, h)))
    base = cv2.resize(bgr, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC) if scale > 1.01 else bgr
    base = cv2.copyMakeBorder(base, 8, 8, 8, 8, cv2.BORDER_REPLICATE)
    gray = cv2.cvtColor(base, cv2.COLOR_BGR2GRAY)
    enh = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(4, 4)).apply(gray)
    return [("upscaled", base), ("clahe", cv2.cvtColor(enh, cv2.COLOR_GRAY2BGR))]


# --------------------------------------------------------------------------- reading

def _group_lines(rows: list[tuple[list[list[float]], str, float]]) -> list[dict[str, Any]]:
    """Order detected text boxes top-to-bottom then left-to-right; merge boxes that sit on one line."""
    items = []
    geom: dict[int, dict[str, Any]] = {}
    for box, text, score in rows:
        pts = np.asarray(box, dtype=np.float32)
        items.append((float(pts[:, 1].mean()), float(pts[:, 1].max() - pts[:, 1].min()), float(pts[:, 0].min()), text, score))
        geom[id(items[-1])] = {"text": text, "confidence": round(float(score), 4),
                               "box": [round(float(pts[:, 0].min()), 1), round(float(pts[:, 1].min()), 1), round(float(pts[:, 0].max()), 1), round(float(pts[:, 1].max()), 1)]}
    items.sort(key=lambda r: r[0])
    groups: list[list[tuple[float, float, float, str, float]]] = []
    for it in items:
        if groups and abs(it[0] - np.mean([g[0] for g in groups[-1]])) < 0.5 * max(1.0, np.mean([g[1] for g in groups[-1]])):
            groups[-1].append(it)
        else:
            groups.append([it])
    out = []
    for g in groups:
        g.sort(key=lambda r: r[2])
        out.append({"text": "".join(r[3] for r in g), "confidence": round(float(min(r[4] for r in g)), 4),
                    "segments": [geom[id(r)] for r in g]})
    return out


# --------------------------------------------------------------------------- layout parsing

HEADER_MAX_HEIGHT_RATIO = 0.7      # a header is printed clearly smaller than the identifier
SAME_ROW_MIN_OVERLAP = 0.5
HEADER_MIN_H_OVERLAP = 0.3


def _seg_geometry(lines: list[dict[str, Any]]) -> list[dict[str, Any]] | None:
    segs = []
    for line in lines:
        parts = line.get("segments")
        if not parts:
            return None                                # recognition-only fallback: no spatial evidence
        for part in parts:
            x0, y0, x1, y1 = part["box"]
            segs.append({"text": part["text"], "conf": part["confidence"], "x0": x0, "y0": y0, "x1": x1, "y1": y1,
                         "h": max(1.0, y1 - y0), "norm": normalize(part["text"])})
    return segs


def _v_overlap(a: dict[str, Any], b: dict[str, Any]) -> float:
    inter = min(a["y1"], b["y1"]) - max(a["y0"], b["y0"])
    return max(0.0, inter) / min(a["h"], b["h"])


def _h_overlap(a: dict[str, Any], b_x0: float, b_x1: float) -> float:
    inter = min(a["x1"], b_x1) - max(a["x0"], b_x0)
    return max(0.0, inter) / max(1.0, a["x1"] - a["x0"])


def parse_layout(lines: list[dict[str, Any]]) -> tuple[str, str | None, str]:
    """(candidate, header_text, status). Separates text ONLY when every other piece of text is a letters-only segment that
    is clearly smaller than the identifier, sits above it and overlaps it horizontally. Anything else (second identifier
    row, small digit stamps, text beside or below, no geometry) keeps the whole reading and says why. Nothing is ever
    guessed, repaired or matched here, and the original text is always kept."""
    whole = normalize("\n".join(l["text"] for l in lines))
    segs = _seg_geometry(lines)
    if segs is None:
        return whole, None, "no_geometry"
    if len(segs) < 2:
        return whole, None, "no_header"
    digit_segs = [s for s in segs if any(c.isdigit() for c in s["norm"])]
    if not digit_segs:
        return whole, None, "no_identifier_segment"        # e.g. a broadcaster banner: stays unsupported / manual review
    anchor = max(digit_segs, key=lambda s: s["h"])
    group = [s for s in digit_segs if s["h"] >= HEADER_MAX_HEIGHT_RATIO * anchor["h"] and _v_overlap(s, anchor) >= SAME_ROW_MIN_OVERLAP]
    if any(s["h"] >= HEADER_MAX_HEIGHT_RATIO * anchor["h"] and s not in group for s in digit_segs):
        return whole, None, "ambiguous_layout"             # a second identifier-sized row
    others = [s for s in segs if s not in group]
    if not others:
        return whole, None, "no_header"
    gx0, gx1 = min(s["x0"] for s in group), max(s["x1"] for s in group)
    gy0 = min(s["y0"] for s in group)
    for o in others:
        letters_only = bool(o["norm"]) and not any(c.isdigit() for c in o["norm"])
        smaller = o["h"] <= HEADER_MAX_HEIGHT_RATIO * anchor["h"]
        above = o["y1"] <= gy0 + 0.25 * anchor["h"]
        overlaps = _h_overlap(o, gx0, gx1) >= HEADER_MIN_H_OVERLAP
        if not (letters_only and smaller and above and overlaps):
            return whole, None, "ambiguous_layout"
    group.sort(key=lambda s: s["x0"])
    header = sorted(others, key=lambda s: (s["y0"], s["x0"]))
    return "".join(s["norm"] for s in group), " ".join(s["text"] for s in header), "header_separated"


def _run_engine(engine: Any, img: np.ndarray) -> list[dict[str, Any]]:
    result, _ = engine(img, use_det=True, use_cls=False, use_rec=True)
    rows = []
    for row in result or []:
        try:
            box, text, score = row[0], str(row[1]).strip(), float(row[2])
        except (IndexError, TypeError, ValueError):
            continue
        if text:
            rows.append((box, text, score))
    lines = _group_lines(rows) if rows else []
    if not lines:                               # detector found no text box: try recognition on the whole crop
        result, _ = engine(img, use_det=False, use_cls=False, use_rec=True)
        for row in result or []:
            try:
                text, score = str(row[0]).strip(), float(row[1])
            except (IndexError, TypeError, ValueError):
                continue
            if text and score >= min_text_score():
                lines.append({"text": text, "confidence": round(score, 4)})
    return lines


def normalize(text: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", (text or "").upper())


def ambiguous_characters(normalized: str) -> list[str]:
    """Characters whose class (letter vs digit) is doubtful from context: a digit-lookalike letter with digits on
    both sides, or a letter-lookalike digit with letters on both sides. Conservative; informational only."""
    flagged = []
    for i in range(1, len(normalized) - 1):
        c, a, b = normalized[i], normalized[i - 1], normalized[i + 1]
        if c in LETTER_LOOKS_LIKE_DIGIT and a.isdigit() and b.isdigit():
            flagged.append(f"{c}@{i}")
        elif c in DIGIT_LOOKS_LIKE_LETTER and a.isalpha() and b.isalpha():
            flagged.append(f"{c}@{i}")
    return flagged


def assess(lines: list[dict[str, Any]]) -> tuple[str, str, list[str]]:
    """(normalized, format_status, review_reasons). Generic shape checks only; no registration rules."""
    raw = "\n".join(l["text"] for l in lines)
    norm = normalize(raw)
    reasons: list[str] = []
    plausible = 4 <= len(norm) <= 10 and any(ch.isdigit() for ch in norm)
    fmt = "generic_plausible" if plausible else "unsupported_format"
    if not plausible:
        reasons.append("unsupported_format")
    if len(lines) > 1:
        reasons.append("multi_line_reading_order_unverified")
    if ambiguous_characters(norm):
        reasons.append("ambiguous_characters")
    return norm, fmt, reasons


def read_plate_crop(crop: Any) -> PlateOcr:
    """OCR one plate crop. Never raises for OCR problems; reports them in ``status``."""
    if not isinstance(crop, np.ndarray) or crop.size == 0 or crop.ndim not in (2, 3):
        return PlateOcr(status="error", error="invalid crop")
    if not ocr_available():
        return PlateOcr(status="unavailable", error="rapidocr_onnxruntime is not installed")
    try:
        engine = get_engine()
        best: tuple[float, str, list[dict[str, Any]]] | None = None
        for name, img in preprocess_variants(crop):
            lines = _run_engine(engine, img)
            if not lines:
                continue
            conf = min(l["confidence"] for l in lines)
            if best is None or conf > best[0]:
                best = (conf, name, lines)
            if conf >= review_confidence():
                break                               # good enough; skip the extra variant
    except ImportError as exc:
        return PlateOcr(status="unavailable", error=str(exc)[:160])
    except Exception as exc:                         # noqa: BLE001
        return PlateOcr(status="error", error=f"{type(exc).__name__}: {str(exc)[:160]}")
    if best is None:
        return PlateOcr(status="no_text")
    conf, variant, lines = best
    norm, fmt, reasons = assess(lines)
    candidate, header_text, parse_status = parse_layout(lines)
    if parse_status == "header_separated":
        # Judge the identifier candidate itself; the separated header no longer makes this a multi-line reading.
        reasons = [r for r in reasons if r not in ("unsupported_format", "multi_line_reading_order_unverified", "ambiguous_characters")]
        plausible = 4 <= len(candidate) <= 10 and any(ch.isdigit() for ch in candidate)
        fmt = "generic_plausible" if plausible else "unsupported_format"
        if not plausible:
            reasons.append("unsupported_format")
        if ambiguous_characters(candidate):
            reasons.append("ambiguous_characters")
    elif parse_status == "ambiguous_layout":
        reasons.append("ambiguous_layout")
    if not norm:
        return PlateOcr(status="no_text", lines=lines, raw_text="\n".join(l["text"] for l in lines), variant=variant)
    if conf < review_confidence():
        reasons.insert(0, "low_ocr_confidence")
    return PlateOcr(status="text_read", lines=lines, raw_text="\n".join(l["text"] for l in lines), confidence=conf,
                    normalized=norm, format_status=fmt, review_reasons=reasons, variant=variant,
                    candidate=candidate, header_text=header_text, parse_status=parse_status)
