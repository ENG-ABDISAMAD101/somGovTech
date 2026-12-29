"""Vehicle + plate detection / tracking.

Uses ultralytics YOLO + built-in ByteTrack when available.
Plate OCR via EasyOCR when available.
Falls back to empty detections with a clear status if models are missing.
"""

from __future__ import annotations

import logging
import time
from dataclasses import asdict, dataclass
from typing import Any

import cv2
import numpy as np

log = logging.getLogger("carla_cctv.detect")


@dataclass
class Detection:
    track_id: int
    # normalized 0-1 xywh (top-left origin)
    x: float
    y: float
    w: float
    h: float
    plate: str
    confidence: float
    speed_mps: float
    tax_status: str  # GREEN | RED | YELLOW
    plate_x: float = 0.0
    plate_y: float = 0.0
    plate_w: float = 0.0
    plate_h: float = 0.0


class Detector:
    def __init__(self) -> None:
        self.model = None
        self.ocr = None
        self._prev_centers: dict[int, tuple[float, float, float]] = {}
        self.status = "uninitialized"
        self._init_models()

    def _init_models(self) -> None:
        try:
            from ultralytics import YOLO

            # yolov8n is small; downloads on first run
            self.model = YOLO("yolov8n.pt")
            self.status = "yolo-ready"
            log.info("YOLO loaded")
        except Exception as exc:  # noqa: BLE001
            self.status = f"yolo-unavailable: {exc}"
            log.warning(self.status)
            return

        try:
            import easyocr

            self.ocr = easyocr.Reader(["en"], gpu=False, verbose=False)
            self.status = "yolo+ocr-ready"
            log.info("EasyOCR loaded")
        except Exception as exc:  # noqa: BLE001
            self.status = f"yolo-ready; ocr-unavailable: {exc}"
            log.warning("EasyOCR unavailable: %s", exc)

    def infer(self, bgr: np.ndarray) -> list[Detection]:
        if self.model is None or bgr is None:
            return []
        h, w = bgr.shape[:2]
        now = time.time()
        results = self.model.track(
            bgr,
            persist=True,
            tracker="bytetrack.yaml",
            classes=[2, 3, 5, 7],  # car, motorcycle, bus, truck
            verbose=False,
            conf=0.35,
        )
        out: list[Detection] = []
        if not results:
            return out
        r0 = results[0]
        boxes = getattr(r0, "boxes", None)
        if boxes is None:
            return out

        for box in boxes:
            xyxy = box.xyxy[0].tolist()
            conf = float(box.conf[0]) if box.conf is not None else 0.0
            tid = int(box.id[0]) if box.id is not None else -1
            if tid < 0:
                continue
            x1, y1, x2, y2 = xyxy
            bw = max(1.0, x2 - x1)
            bh = max(1.0, y2 - y1)
            cx = (x1 + x2) * 0.5
            cy = (y1 + y2) * 0.5

            speed = 0.0
            prev = self._prev_centers.get(tid)
            if prev:
                dt = max(1e-3, now - prev[2])
                # pixels/sec → rough m/s scale (CCTV approx)
                speed = float(np.hypot(cx - prev[0], cy - prev[1]) / dt * 0.05)
            self._prev_centers[tid] = (cx, cy, now)

            plate_text = ""
            plate_box = (0.0, 0.0, 0.0, 0.0)
            crop = bgr[int(y1) : int(y2), int(x1) : int(x2)]
            if self.ocr is not None and crop.size > 0 and bh > 40:
                plate_text, plate_box = self._read_plate(crop, x1, y1, w, h)

            # Tax must come from Mongo registry via API — never invent here.
            out.append(
                Detection(
                    track_id=tid,
                    x=x1 / w,
                    y=y1 / h,
                    w=bw / w,
                    h=bh / h,
                    plate=plate_text or "UNREADABLE",
                    confidence=conf if plate_text else conf * 0.5,
                    speed_mps=speed,
                    tax_status="GRAY",
                    plate_x=plate_box[0],
                    plate_y=plate_box[1],
                    plate_w=plate_box[2],
                    plate_h=plate_box[3],
                )
            )
        return out

    def _read_plate(self, crop: np.ndarray, ox: float, oy: float, fw: int, fh: int) -> tuple[str, tuple[float, float, float, float]]:
        assert self.ocr is not None
        # Focus lower third of vehicle (rear plate area)
        ch, cw = crop.shape[:2]
        roi = crop[int(ch * 0.55) : ch, int(cw * 0.15) : int(cw * 0.85)]
        if roi.size == 0:
            return "", (0, 0, 0, 0)
        try:
            reads = self.ocr.readtext(roi)
        except Exception:  # noqa: BLE001
            return "", (0, 0, 0, 0)
        best = ""
        best_score = 0.0
        best_box = None
        for item in reads:
            box, text, score = item
            cleaned = "".join(ch for ch in text.upper() if ch.isalnum() or ch in "-")
            if len(cleaned) < 4 or score < 0.35:
                continue
            if score > best_score:
                best_score = float(score)
                best = cleaned
                best_box = box
        if not best or best_box is None:
            return "", (0, 0, 0, 0)
        xs = [p[0] for p in best_box]
        ys = [p[1] for p in best_box]
        px1 = (ox + cw * 0.15 + min(xs)) / fw
        py1 = (oy + ch * 0.55 + min(ys)) / fh
        px2 = (ox + cw * 0.15 + max(xs)) / fw
        py2 = (oy + ch * 0.55 + max(ys)) / fh
        return best, (px1, py1, max(0.0, px2 - px1), max(0.0, py2 - py1))

    @staticmethod
    def merge_gt_speed(dets: list[Detection], gt_boxes: list[dict[str, Any]]) -> list[Detection]:
        """Attach CARLA ground-truth speed when a GT box overlaps a YOLO track."""
        if not gt_boxes:
            return dets
        for d in dets:
            best_iou = 0.0
            best_speed = d.speed_mps
            for g in gt_boxes:
                iou = _iou_xywh(d.x, d.y, d.w, d.h, g["x"], g["y"], g["w"], g["h"])
                if iou > best_iou:
                    best_iou = iou
                    best_speed = float(g.get("speed_mps", d.speed_mps))
            if best_iou > 0.15:
                d.speed_mps = best_speed
        return dets


def _iou_xywh(ax: float, ay: float, aw: float, ah: float, bx: float, by: float, bw: float, bh: float) -> float:
    ax2, ay2 = ax + aw, ay + ah
    bx2, by2 = bx + bw, by + bh
    ix1, iy1 = max(ax, bx), max(ay, by)
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    iw, ih = max(0.0, ix2 - ix1), max(0.0, iy2 - iy1)
    inter = iw * ih
    if inter <= 0:
        return 0.0
    union = aw * ah + bw * bh - inter
    return inter / union if union > 0 else 0.0


def detections_payload(dets: list[Detection], meta: dict[str, Any]) -> dict[str, Any]:
    return {
        **meta,
        "detections": [asdict(d) for d in dets],
    }
