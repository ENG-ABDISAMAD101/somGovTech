"""Async plate OCR — max 1 in-flight on CPU; never block the detect loop."""

from __future__ import annotations

import queue
import threading
import time
from dataclasses import dataclass
from typing import Any, Callable

import numpy as np

from ..plates import (
    PlateReader,
    format_plate,
    looks_like_plate,
    plate_crops_with_meta,
    plate_owner_track,
    resolve_ocr_against_registry,
)


@dataclass
class OcrJob:
    track_id: int
    media_time_s: float
    frame_idx: int
    x1: float
    y1: float
    x2: float
    y2: float
    frame_bgr: np.ndarray
    frame_boxes: list[tuple[int, dict[str, float]]]
    width: int
    height: int


@dataclass
class OcrResult:
    track_id: int
    media_time_s: float
    frame_idx: int
    plate: str
    confidence: float
    vehicle_bbox: dict[str, float] | None
    plate_bbox: dict[str, float] | None
    latency_ms: float


OnOcrResult = Callable[[OcrResult], None]


class AsyncPlateOcrQueue:
    def __init__(
        self,
        reader: PlateReader,
        *,
        registry_plates: list[str] | None = None,
        maxsize: int = 4,
        on_result: OnOcrResult | None = None,
    ) -> None:
        self.reader = reader
        self.registry_plates = registry_plates or []
        self.on_result = on_result
        self._q: queue.Queue[OcrJob | None] = queue.Queue(maxsize=max(1, maxsize))
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self.dropped = 0
        self.completed = 0
        self.total_ocr_s = 0.0
        self.last_latency_ms = 0.0

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._run, name="plate-ocr", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        # Clear backlog so the sentinel can be enqueued
        while True:
            try:
                self._q.get_nowait()
            except queue.Empty:
                break
        try:
            self._q.put_nowait(None)
        except queue.Full:
            pass
        if self._thread:
            self._thread.join(timeout=30.0)

    def submit(self, job: OcrJob) -> bool:
        """Non-blocking submit. Always prefer the newest large-vehicle job on CPU."""
        if self._q.full():
            try:
                self._q.get_nowait()
                self.dropped += 1
            except queue.Empty:
                pass
        try:
            self._q.put_nowait(job)
            return True
        except queue.Full:
            self.dropped += 1
            return False

    def pending(self) -> int:
        return self._q.qsize()

    def _run(self) -> None:
        while not self._stop.is_set():
            try:
                job = self._q.get(timeout=0.25)
            except queue.Empty:
                continue
            if job is None:
                break
            t0 = time.perf_counter()
            try:
                result = self._process(job)
            except Exception as exc:  # noqa: BLE001
                print(f"OCR worker error: {exc}", flush=True)
                result = None
            self.total_ocr_s += time.perf_counter() - t0
            self.last_latency_ms = (time.perf_counter() - t0) * 1000
            if result and self.on_result:
                self.on_result(result)
            else:
                print(
                    f"OCR done-empty t={job.media_time_s:.1f} track={job.track_id} "
                    f"ms={self.last_latency_ms:.0f}",
                    flush=True,
                )
            self.completed += 1

    def _process(self, job: OcrJob) -> OcrResult | None:
        t0 = time.perf_counter()
        crop_meta = plate_crops_with_meta(job.frame_bgr, job.x1, job.y1, job.x2, job.y2)
        if not crop_meta:
            self.last_latency_ms = (time.perf_counter() - t0) * 1000
            print(
                f"OCR empty-crops t={job.media_time_s:.1f} track={job.track_id} "
                f"box=({job.x1:.0f},{job.y1:.0f})-({job.x2:.0f},{job.y2:.0f})",
                flush=True,
            )
            return None
        hit_plate = None
        hit_conf = 0.0
        hit_plate_bbox = None
        raw_reads: list[str] = []
        for crop, plate_bb in crop_meta[:4]:
            plate, pconf = self.reader.read_crop(crop, registry=self.registry_plates)
            if plate:
                raw_reads.append(f"{plate}:{pconf:.2f}")
            if not plate:
                continue
            hit = resolve_ocr_against_registry(plate, self.registry_plates)
            if hit:
                hit_plate, hit_conf = format_plate(hit), max(float(pconf), 0.35)
                hit_plate_bbox = plate_bb
                break
            # Accept strict plate shape even without registry (BLUE until tax).
            # CPU EasyOCR often returns 0.15–0.30 on distant Mogadishu plates.
            if looks_like_plate(plate) and float(pconf) >= 0.12:
                hit_plate, hit_conf = format_plate(plate), float(pconf)
                hit_plate_bbox = plate_bb
                break
        latency_ms = (time.perf_counter() - t0) * 1000
        self.last_latency_ms = latency_ms
        if not hit_plate:
            if raw_reads:
                print(
                    f"OCR no-accept t={job.media_time_s:.1f} track={job.track_id} raw={raw_reads[:4]}",
                    flush=True,
                )
            return None
        owner = job.track_id
        if hit_plate_bbox:
            rebound = plate_owner_track(hit_plate_bbox, job.frame_boxes)
            if rebound is not None:
                owner = rebound
        nw = max(1.0, float(job.width))
        nh = max(1.0, float(job.height))
        owner_box = next((b for tid, b in job.frame_boxes if tid == owner), None)
        if owner_box is None:
            owner_box = {
                "x": job.x1 / nw,
                "y": job.y1 / nh,
                "w": (job.x2 - job.x1) / nw,
                "h": (job.y2 - job.y1) / nh,
            }
        return OcrResult(
            track_id=owner,
            media_time_s=job.media_time_s,
            frame_idx=job.frame_idx,
            plate=hit_plate,
            confidence=hit_conf,
            vehicle_bbox=owner_box,
            plate_bbox=hit_plate_bbox if isinstance(hit_plate_bbox, dict) else None,
            latency_ms=latency_ms,
        )
