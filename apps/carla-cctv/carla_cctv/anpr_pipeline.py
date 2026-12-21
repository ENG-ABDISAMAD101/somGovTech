"""ANPR pipeline: vehicle detect → plate region → OCR from RGB only.

Never uses CARLA ground-truth plate text as OCR input.
Tax status is NOT invented here — callers look up MongoDB.
"""

from __future__ import annotations

import logging
import re
import time
from dataclasses import asdict, dataclass, field
from typing import Any

import cv2
import numpy as np

log = logging.getLogger("carla_cctv.anpr")

VEHICLE_CLASSES = {2: "car", 3: "motorcycle", 5: "bus", 7: "truck"}
OCR_MIN_CONF = 0.45
PLATE_PATTERN = re.compile(r"^[A-Z]{2,4}-?\d{3,5}$")
# Prefer Somali sim form MOG-#### (exactly 4 digits) when ranking OCR candidates.
MOG_SIM_PATTERN = re.compile(r"^[A-Z]{2,4}-\d{4}$")


@dataclass
class AnprResult:
    track_id: int
    vehicle_class: str
    vehicle_confidence: float
    vehicle_xyxy: list[int]
    plate_xyxy: list[int] | None
    plate_confidence: float
    plate_raw: str
    plate_normalized: str
    ocr_confidence: float
    status: str  # OK | LOW_CONFIDENCE | UNREADABLE | NO_PLATE
    crop_bgr: np.ndarray | None = field(default=None, repr=False)
    latencies_ms: dict[str, float] = field(default_factory=dict)

    def public_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d.pop("crop_bgr", None)
        return d


def normalize_plate(text: str) -> str:
    return "".join(ch for ch in text.upper() if ch.isalnum())


def format_mog(text: str) -> str:
    n = normalize_plate(text)
    m = re.match(r"^([A-Z]{2,4})(\d{3,5})$", n)
    if m:
        return f"{m.group(1)}-{m.group(2)}"
    return n


class AnprPipeline:
    def __init__(self, *, device: str | int = 0, ocr_gpu: bool = True) -> None:
        self.device = device
        self.vehicle_model = None
        self.plate_model = None
        self.ocr = None
        self.status = "uninitialized"
        self._prev_centers: dict[int, tuple[float, float, float]] = {}
        self._init(ocr_gpu=ocr_gpu)

    def _init(self, *, ocr_gpu: bool) -> None:
        try:
            from ultralytics import YOLO

            self.vehicle_model = YOLO("yolov8n.pt")
            self.status = "yolo-ready"
        except Exception as exc:  # noqa: BLE001
            self.status = f"yolo-unavailable: {exc}"
            log.warning(self.status)
            return

        # Optional dedicated plate detector (pretrained). Fail soft.
        for candidate in (
            "keremberke/yolov8n-license-plate-detection",
            "license-plate-finetune-v1n.pt",
        ):
            try:
                self.plate_model = YOLO(candidate)
                log.info("Plate detector loaded: %s", candidate)
                break
            except Exception:  # noqa: BLE001
                self.plate_model = None

        try:
            import easyocr

            self.ocr = easyocr.Reader(["en"], gpu=ocr_gpu, verbose=False)
            self.status = "yolo+ocr-ready" if self.plate_model is None else "yolo+plate+ocr-ready"
        except Exception as exc:  # noqa: BLE001
            self.status = f"{self.status}; ocr-unavailable: {exc}"
            log.warning(self.status)

    def process(self, bgr: np.ndarray, *, conf: float = 0.35) -> list[AnprResult]:
        if self.vehicle_model is None or bgr is None:
            return []
        h, w = bgr.shape[:2]
        t0 = time.time()
        results = self.vehicle_model.track(
            bgr,
            persist=True,
            tracker="bytetrack.yaml",
            classes=list(VEHICLE_CLASSES.keys()),
            verbose=False,
            conf=conf,
            device=self.device,
        )
        veh_ms = (time.time() - t0) * 1000.0
        out: list[AnprResult] = []
        if not results or results[0].boxes is None:
            return out

        for box in results[0].boxes:
            xyxy = [int(v) for v in box.xyxy[0].tolist()]
            vconf = float(box.conf[0]) if box.conf is not None else 0.0
            cls_id = int(box.cls[0]) if box.cls is not None else 2
            tid = int(box.id[0]) if box.id is not None else -1
            if tid < 0:
                tid = abs(hash(tuple(xyxy))) % 10_000

            x1, y1, x2, y2 = xyxy
            x1, y1 = max(0, x1), max(0, y1)
            x2, y2 = min(w - 1, x2), min(h - 1, y2)
            crop = bgr[y1:y2, x1:x2]
            if crop.size == 0:
                continue

            t1 = time.time()
            plate_xyxy_abs, plate_conf, plate_crop = self._detect_plate(crop, x1, y1)
            plate_ms = (time.time() - t1) * 1000.0

            t2 = time.time()
            raw, ocr_conf, status = self._ocr_plate(plate_crop if plate_crop is not None else crop)
            ocr_ms = (time.time() - t2) * 1000.0

            out.append(
                AnprResult(
                    track_id=tid,
                    vehicle_class=VEHICLE_CLASSES.get(cls_id, "car"),
                    vehicle_confidence=round(vconf, 4),
                    vehicle_xyxy=xyxy,
                    plate_xyxy=plate_xyxy_abs,
                    plate_confidence=round(plate_conf, 4),
                    plate_raw=raw,
                    plate_normalized=normalize_plate(raw) if raw not in ("", "UNREADABLE", "LOW_CONFIDENCE") else "",
                    ocr_confidence=round(ocr_conf, 4),
                    status=status,
                    crop_bgr=plate_crop,
                    latencies_ms={
                        "vehicle_ms": round(veh_ms, 2),
                        "plate_ms": round(plate_ms, 2),
                        "ocr_ms": round(ocr_ms, 2),
                        "e2e_ms": round(veh_ms + plate_ms + ocr_ms, 2),
                    },
                )
            )
        return out

    def _detect_plate(
        self, vehicle_bgr: np.ndarray, ox: int, oy: int
    ) -> tuple[list[int] | None, float, np.ndarray | None]:
        vh, vw = vehicle_bgr.shape[:2]
        # Prefer dedicated plate model on vehicle crop
        if self.plate_model is not None:
            try:
                res = self.plate_model.predict(vehicle_bgr, conf=0.25, verbose=False, device=self.device)
                if res and res[0].boxes is not None and len(res[0].boxes):
                    best = max(res[0].boxes, key=lambda b: float(b.conf[0]))
                    px1, py1, px2, py2 = [int(v) for v in best.xyxy[0].tolist()]
                    crop = vehicle_bgr[py1:py2, px1:px2]
                    abs_box = [ox + px1, oy + py1, ox + px2, oy + py2]
                    return abs_box, float(best.conf[0]), crop
            except Exception as exc:  # noqa: BLE001
                log.debug("plate model failed: %s", exc)

        # Heuristic: lower third of vehicle (rear plate)
        y0 = int(vh * 0.55)
        x0, x1 = int(vw * 0.12), int(vw * 0.88)
        roi = vehicle_bgr[y0:vh, x0:x1]
        if roi.size == 0:
            return None, 0.0, None

        # Classical white-ish rectangle hunt
        gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
        blur = cv2.bilateralFilter(gray, 7, 50, 50)
        edges = cv2.Canny(blur, 60, 160)
        edges = cv2.dilate(edges, np.ones((3, 3), np.uint8), iterations=1)
        contours, _ = cv2.findContours(edges, cv2.RETR_TREE, cv2.CHAIN_APPROX_SIMPLE)
        best = None
        best_score = 0.0
        rh, rw = roi.shape[:2]
        for cnt in contours:
            x, y, bw, bh = cv2.boundingRect(cnt)
            if bw < 40 or bh < 12:
                continue
            aspect = bw / float(bh)
            if aspect < 2.0 or aspect > 7.5:
                continue
            area = bw * bh
            if area < 800 or area > rw * rh * 0.6:
                continue
            score = area * (1.0 - abs(aspect - 4.0) / 4.0)
            if score > best_score:
                best_score = score
                best = (x, y, bw, bh)

        if best is None:
            # Fallback whole lower ROI as plate candidate
            abs_box = [ox + x0, oy + y0, ox + x1, oy + vh]
            return abs_box, 0.25, roi.copy()

        x, y, bw, bh = best
        pad = 4
        x1c = max(0, x - pad)
        y1c = max(0, y - pad)
        x2c = min(rw, x + bw + pad)
        y2c = min(rh, y + bh + pad)
        crop = roi[y1c:y2c, x1c:x2c]
        abs_box = [ox + x0 + x1c, oy + y0 + y1c, ox + x0 + x2c, oy + y0 + y2c]
        conf = min(0.85, 0.35 + best_score / (rw * rh + 1e-6))
        return abs_box, conf, crop

    def _preprocess_plate(self, crop: np.ndarray) -> np.ndarray:
        if crop is None or crop.size == 0:
            return crop
        h, w = crop.shape[:2]
        scale = 1.0
        if w < 160:
            scale = 160.0 / max(1, w)
        if scale != 1.0:
            crop = cv2.resize(crop, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
        lab = cv2.cvtColor(crop, cv2.COLOR_BGR2LAB)
        l, a, b = cv2.split(lab)
        l2 = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(l)
        enhanced = cv2.cvtColor(cv2.merge([l2, a, b]), cv2.COLOR_LAB2BGR)
        return cv2.fastNlMeansDenoisingColored(enhanced, None, 5, 5, 7, 21)

    def _ocr_plate(self, crop: np.ndarray | None) -> tuple[str, float, str]:
        if self.ocr is None or crop is None or crop.size == 0:
            return "UNREADABLE", 0.0, "UNREADABLE"
        prep = self._preprocess_plate(crop)
        try:
            reads = self.ocr.readtext(prep)
        except Exception:  # noqa: BLE001
            return "UNREADABLE", 0.0, "UNREADABLE"

        candidates: list[tuple[str, float, bool]] = []
        for item in reads:
            _box, text, score = item
            cleaned = format_mog("".join(ch for ch in text.upper() if ch.isalnum() or ch in "-"))
            norm = normalize_plate(cleaned)
            if len(norm) < 4:
                continue
            # Prefer MOG-#### style; drop obvious non-plate words (country labels).
            if norm in ("SOMALIA", "ISOMALIA", "TSOMALIA", "SIM", "SOMALI"):
                continue
            patterned = bool(PLATE_PATTERN.match(cleaned.replace(" ", "")))
            candidates.append((cleaned, float(score), patterned))
            # Common OCR artifact: trailing border read as extra digit (MOG-20451 → also try MOG-2045).
            # Derived from OCR text only — never injects ground-truth plate strings.
            m5 = re.match(r"^([A-Z]{2,4})-?(\d{5})$", cleaned.replace(" ", ""))
            if m5:
                trimmed = f"{m5.group(1)}-{m5.group(2)[:4]}"
                candidates.append((trimmed, float(score) * 0.98, True))

        if not candidates:
            return "UNREADABLE", 0.0, "UNREADABLE"

        patterned = [c for c in candidates if c[2]]
        pool = patterned if patterned else candidates

        def rank(c: tuple[str, float, bool]) -> float:
            text, score, is_pat = c
            bonus = 0.0
            if MOG_SIM_PATTERN.match(text.replace(" ", "")):
                bonus += 0.25
            elif is_pat:
                bonus += 0.12
            return score + bonus

        best_text, best_score, _ = max(pool, key=rank)
        conf = min(1.0, max(0.0, best_score))
        if conf < OCR_MIN_CONF:
            return "LOW_CONFIDENCE", conf, "LOW_CONFIDENCE"
        # Never invent — return what was read from RGB only
        return format_mog(best_text), conf, "OK"


def annotate_frame(bgr: np.ndarray, results: list[AnprResult]) -> np.ndarray:
    vis = bgr.copy()
    for r in results:
        x1, y1, x2, y2 = r.vehicle_xyxy
        cv2.rectangle(vis, (x1, y1), (x2, y2), (0, 200, 0), 2)
        label = f"id:{r.track_id} {r.vehicle_class} {r.vehicle_confidence:.2f}"
        cv2.putText(vis, label, (x1, max(20, y1 - 8)), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 200, 0), 1)
        if r.plate_xyxy:
            px1, py1, px2, py2 = r.plate_xyxy
            cv2.rectangle(vis, (px1, py1), (px2, py2), (0, 220, 255), 2)
        plate_label = r.plate_raw if r.status == "OK" else r.status
        cv2.putText(
            vis,
            f"{plate_label} ({r.ocr_confidence:.0%})",
            (x1, min(vis.shape[0] - 8, y2 + 18)),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.55,
            (0, 220, 255),
            2,
        )
    return vis
