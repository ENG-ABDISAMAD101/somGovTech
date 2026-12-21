"""Shared streaming inference engine for file playback and live CCTV."""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass, field
from typing import Any, Callable

from ..device import resolve_device
from ..models import get_yolo
from ..perf import PerfCounters
from ..plates import PlateReader
from .frame_source import FramePacket, FrameSource
from .lifecycle import LiveTrack, TrackLifecycle, TrackState
from .ocr_queue import AsyncPlateOcrQueue, OcrJob, OcrResult
from .tax_cache import TaxCache, TaxResolver

VEHICLE_CLS = {2: "car", 3: "motorcycle", 5: "bus", 7: "truck"}

EventCb = Callable[[dict[str, Any]], None]


@dataclass
class StreamSettings:
    sample_fps: float = 2.0
    imgsz: int = 512
    conf_threshold: float = 0.35
    vehicle_model: str = "yolo11n.pt"
    inference_backend: str = "auto"
    device: str = "cpu"
    tracker: str = "bytetrack"
    occluded_ttl_s: float = 0.75
    lost_ttl_s: float = 1.5
    ocr_queue_size: int = 4
    # Target display delay so inference can stay ahead of playback (seconds)
    target_delay_s: float = 2.0
    source_label: str = "recorded"  # recorded | live


@dataclass
class StreamMetrics:
    frames_decoded: int = 0
    frames_inferred: int = 0
    process_fps: float = 0.0
    infer_ms_avg: float = 0.0
    ocr_latency_ms_avg: float = 0.0
    time_to_first_vehicle_s: float | None = None
    time_to_first_plate_s: float | None = None
    peak_rss_mb: float = 0.0
    track_expire_delay_s_avg: float = 0.0
    delay_s: float = 2.0
    dropped_frames: int = 0
    dropped_ocr: int = 0
    events_emitted: int = 0

    def as_dict(self) -> dict[str, Any]:
        return {
            "frames_decoded": self.frames_decoded,
            "frames_inferred": self.frames_inferred,
            "process_fps": round(self.process_fps, 3),
            "infer_ms_avg": round(self.infer_ms_avg, 2),
            "ocr_latency_ms_avg": round(self.ocr_latency_ms_avg, 2),
            "time_to_first_vehicle_s": self.time_to_first_vehicle_s,
            "time_to_first_plate_s": self.time_to_first_plate_s,
            "peak_rss_mb": self.peak_rss_mb,
            "track_expire_delay_s_avg": round(self.track_expire_delay_s_avg, 3),
            "delay_s": self.delay_s,
            "dropped_frames": self.dropped_frames,
            "dropped_ocr": self.dropped_ocr,
            "events_emitted": self.events_emitted,
        }


# Process-wide model/OCR reuse
_READER: PlateReader | None = None
_YOLO = None
_YOLO_META: tuple[str, str] | None = None


def _reader() -> PlateReader:
    global _READER
    if _READER is None:
        _READER = PlateReader()
    return _READER


def _yolo(settings: StreamSettings):
    global _YOLO, _YOLO_META
    device = resolve_device(settings.device)
    if _YOLO is None or _YOLO_META is None:
        model, path, backend = get_yolo(
            settings.vehicle_model, device=device, backend=settings.inference_backend
        )
        _YOLO = model
        _YOLO_META = (path, backend)
    return _YOLO, _YOLO_META[0], _YOLO_META[1], device


class StreamingEngine:
    def __init__(
        self,
        source: FrameSource,
        *,
        settings: StreamSettings | None = None,
        registry_plates: list[str] | None = None,
        tax_resolver: TaxResolver | None = None,
        on_event: EventCb | None = None,
    ) -> None:
        self.source = source
        self.settings = settings or StreamSettings()
        self.registry_plates = registry_plates or []
        self.on_event = on_event
        self.lifecycle = TrackLifecycle(
            occluded_ttl_s=self.settings.occluded_ttl_s,
            lost_ttl_s=self.settings.lost_ttl_s,
        )
        self.tax = TaxCache(tax_resolver)
        self.metrics = StreamMetrics(delay_s=self.settings.target_delay_s)
        self.perf = PerfCounters(
            sample_fps=self.settings.sample_fps,
            imgsz=self.settings.imgsz,
            device=self.settings.device,
        )
        self._ocr: AsyncPlateOcrQueue | None = None
        self._lock = threading.Lock()
        self._running = False
        self._cursor_s = 0.0
        self._expire_delays: list[float] = []
        self._infer_ms: list[float] = []
        self._ocr_ms: list[float] = []
        self._wall_t0 = 0.0
        self._plated_tracks: set[int] = set()
        self._ocr_attempted_at: dict[int, float] = {}

    def set_cursor(self, media_time_s: float) -> None:
        with self._lock:
            self._cursor_s = max(0.0, float(media_time_s))

    def get_cursor(self) -> float:
        with self._lock:
            return self._cursor_s

    def _emit(self, event: dict[str, Any]) -> None:
        event.setdefault("source", self.settings.source_label)
        event.setdefault("establishes_violation", False)
        event.setdefault("delay_s", self.metrics.delay_s)
        self.metrics.events_emitted += 1
        if self.on_event:
            self.on_event(event)

    def _on_ocr(self, result: OcrResult) -> None:
        self._ocr_ms.append(result.latency_ms)
        if len(self._ocr_ms) > 64:
            self._ocr_ms = self._ocr_ms[-64:]
        self.metrics.ocr_latency_ms_avg = sum(self._ocr_ms) / len(self._ocr_ms)
        tr = self.lifecycle.attach_plate(
            result.track_id,
            plate=result.plate,
            confidence=result.confidence,
            media_time_s=result.media_time_s,
            vehicle_bbox=result.vehicle_bbox,
            plate_bbox=result.plate_bbox,
        )
        if tr is None:
            return
        if self.metrics.time_to_first_plate_s is None:
            self.metrics.time_to_first_plate_s = round(time.perf_counter() - self._wall_t0, 3)
        tax_status = self.tax.lookup(result.plate, track_id=result.track_id)
        self.lifecycle.attach_tax(result.track_id, tax_status)
        self._plated_tracks.add(result.track_id)
        self._emit(
            {
                "type": "plate",
                "mediaTime_s": round(result.media_time_s, 4),
                "track_id": result.track_id,
                "state": tr.state.value,
                "bbox": tr.bbox,
                "plate": result.plate,
                "plate_confidence": result.confidence,
                "plate_bbox": result.plate_bbox,
                "tax_status": tr.tax_status,
                "latency_ms": round(result.latency_ms, 1),
            }
        )
        if tax_status:
            self._emit(
                {
                    "type": "tax",
                    "mediaTime_s": round(result.media_time_s, 4),
                    "track_id": result.track_id,
                    "state": tr.state.value,
                    "bbox": tr.bbox,
                    "plate": result.plate,
                    "tax_status": tax_status,
                    "latency_ms": round(result.latency_ms, 1),
                }
            )

    def _track_event(self, tr: LiveTrack, media_time_s: float, latency_ms: float) -> dict[str, Any]:
        return {
            "type": "track",
            "mediaTime_s": round(media_time_s, 4),
            "track_id": tr.track_id,
            "state": tr.state.value,
            "bbox": tr.bbox,
            "confidence": tr.confidence,
            "class": tr.class_name,
            "plate": tr.plate if tr.state in (TrackState.ACTIVE, TrackState.OCCLUDED) else None,
            "plate_bbox": tr.plate_bbox if tr.plate else None,
            "tax_status": tr.tax_status if tr.plate else None,
            "latency_ms": round(latency_ms, 1),
        }

    def run(
        self,
        *,
        start_s: float = 0.0,
        end_s: float | None = None,
        realtime: bool = False,
        max_wall_s: float | None = None,
    ) -> StreamMetrics:
        """
        Process frames from the source.
        - realtime=False: process as fast as CPU allows (acceptance / catch-up)
        - realtime=True: pace near source_fps / sample stride (live CCTV feel)
        """
        settings = self.settings
        model, model_path, backend, device = _yolo(settings)
        self.perf.backend = backend
        self.perf.model = model_path
        self.perf.device = device
        reader = _reader()
        # Warm OCR before the loop so the first plate job is not stuck behind model load
        try:
            reader._ensure()  # noqa: SLF001
        except Exception as exc:  # noqa: BLE001
            print(f"OCR warm-up warning: {exc}", flush=True)
        self._ocr = AsyncPlateOcrQueue(
            reader,
            registry_plates=self.registry_plates,
            maxsize=2,
            on_result=self._on_ocr,
        )
        # Sync OCR on CPU — do not start async worker (avoids dropping readable frames)
        self._running = True
        self._wall_t0 = time.perf_counter()
        self._emit(
            {
                "type": "session_start",
                "mediaTime_s": start_s,
                "delay_s": settings.target_delay_s,
                "models": {"vehicle": model_path, "backend": backend, "sampleFps": settings.sample_fps},
            }
        )

        sample_fps = max(1.0, min(15.0, float(settings.sample_fps)))
        src_fps = max(1e-3, float(self.source.source_fps or 25.0))
        stride = max(1, int(round(src_fps / sample_fps)))
        tracker_name = "bytetrack.yaml" if settings.tracker == "bytetrack" else "botsort.yaml"
        width = self.source.width or 0
        height = self.source.height or 0

        try:
            for pkt in self.source.frames(start_s=start_s, end_s=end_s):
                if not self._running:
                    break
                if max_wall_s is not None and (time.perf_counter() - self._wall_t0) > max_wall_s:
                    break
                self.metrics.frames_decoded += 1
                self.perf.frames_total += 1
                self.perf.note_rss()
                self.metrics.peak_rss_mb = self.perf.peak_rss_mb

                # Sample stride — decode every frame cheaply, infer on stride
                if pkt.frame_idx % stride != 0:
                    continue

                # Playback cursor gate: stay ahead of UI by target_delay only when realtime
                if realtime:
                    cursor = self.get_cursor()
                    ahead = pkt.media_time_s - cursor
                    if ahead > settings.target_delay_s + 1.0:
                        # Too far ahead of playback — wait briefly
                        time.sleep(0.05)
                        continue

                t_inf = time.perf_counter()
                results = model.track(
                    pkt.bgr,
                    persist=True,
                    tracker=tracker_name,
                    verbose=False,
                    classes=list(VEHICLE_CLS.keys()),
                    conf=settings.conf_threshold,
                    imgsz=settings.imgsz,
                    device=device,
                )
                infer_ms = (time.perf_counter() - t_inf) * 1000
                self._infer_ms.append(infer_ms)
                if len(self._infer_ms) > 64:
                    self._infer_ms = self._infer_ms[-64:]
                self.metrics.infer_ms_avg = sum(self._infer_ms) / len(self._infer_ms)
                self.perf.infer_s += infer_ms / 1000.0
                self.perf.frames_inferred += 1
                self.metrics.frames_inferred += 1

                width = pkt.width or width
                height = pkt.height or height
                seen: set[int] = set()
                ocr_candidates: list[tuple[float, float, int, float, float, float, float]] = []
                frame_boxes: list[tuple[int, dict[str, float]]] = []

                if results and results[0].boxes is not None and len(results[0].boxes):
                    boxes = results[0].boxes
                    for i in range(len(boxes)):
                        xyxy = boxes.xyxy[i].cpu().numpy()
                        score = float(boxes.conf[i].cpu().numpy())
                        cls_id = int(boxes.cls[i].cpu().numpy())
                        raw_tid = int(boxes.id[i].cpu().numpy()) if boxes.id is not None else (900000 + i)
                        x1, y1, x2, y2 = map(float, xyxy)
                        x1, y1 = max(0.0, x1), max(0.0, y1)
                        x2, y2 = min(float(width), x2), min(float(height), y2)
                        bw, bh = max(1.0, x2 - x1), max(1.0, y2 - y1)
                        bbox = {
                            "x": x1 / max(1.0, float(width)),
                            "y": y1 / max(1.0, float(height)),
                            "w": bw / max(1.0, float(width)),
                            "h": bh / max(1.0, float(height)),
                        }
                        tr = self.lifecycle.observe(
                            raw_track_id=raw_tid,
                            media_time_s=pkt.media_time_s,
                            frame_idx=pkt.frame_idx + 1,
                            bbox=bbox,
                            confidence=score,
                            class_name=VEHICLE_CLS.get(cls_id, "vehicle"),
                        )
                        seen.add(tr.track_id)
                        frame_boxes.append((tr.track_id, bbox))
                        if self.metrics.time_to_first_vehicle_s is None:
                            self.metrics.time_to_first_vehicle_s = round(
                                time.perf_counter() - self._wall_t0, 3
                            )
                        e2e_ms = (time.perf_counter() - pkt.wall_time_s) * 1000
                        self._emit(self._track_event(tr, pkt.media_time_s, e2e_ms))
                        # Only OCR when the plate face is likely readable (large on-screen body)
                        frame_area = max(1.0, float(width) * float(height))
                        last_try = self._ocr_attempted_at.get(tr.track_id)
                        due = last_try is None or (pkt.media_time_s - last_try) >= 2.0
                        if (
                            (bw * bh) >= frame_area * 0.035
                            and bw >= 120
                            and bh >= 90
                            and tr.track_id not in self._plated_tracks
                            and due
                        ):
                            ocr_candidates.append((bw * bh, score, tr.track_id, x1, y1, x2, y2))

                # Expire missed tracks
                for exp in self.lifecycle.tick(pkt.media_time_s, seen):
                    self._expire_delays.append(settings.lost_ttl_s)
                    self.tax.invalidate_track(int(exp["track_id"]))
                    self._plated_tracks.discard(int(exp["track_id"]))
                    self._emit(exp)

                if self._expire_delays:
                    self.metrics.track_expire_delay_s_avg = sum(self._expire_delays) / len(
                        self._expire_delays
                    )

                # CPU-honest OCR: sync on the single largest unread vehicle this sample.
                # Async queue remains for live backlog shedding, but sync prevents dropping
                # the readable plate frame while EasyOCR is busy (measured OCR-bound host).
                if ocr_candidates and self._ocr:
                    ocr_candidates.sort(reverse=True)
                    area0, _, tid, x1, y1, x2, y2 = ocr_candidates[0]
                    job = OcrJob(
                        track_id=tid,
                        media_time_s=pkt.media_time_s,
                        frame_idx=pkt.frame_idx + 1,
                        x1=x1,
                        y1=y1,
                        x2=x2,
                        y2=y2,
                        frame_bgr=pkt.bgr,
                        frame_boxes=list(frame_boxes),
                        width=width,
                        height=height,
                    )
                    self._ocr_attempted_at[tid] = pkt.media_time_s
                    t_ocr = time.perf_counter()
                    try:
                        result = self._ocr._process(job)  # noqa: SLF001
                    except Exception as exc:  # noqa: BLE001
                        print(f"OCR sync error: {exc}", flush=True)
                        result = None
                    dt = time.perf_counter() - t_ocr
                    self.perf.ocr_s += dt
                    self.perf.frames_ocr += 1
                    self._ocr.completed += 1
                    if result:
                        self._on_ocr(result)
                        self._plated_tracks.add(result.track_id)
                    else:
                        print(
                            f"OCR sync-empty t={pkt.media_time_s:.1f} track={tid} "
                            f"area={area0:.0f} ms={dt*1000:.0f}",
                            flush=True,
                        )

                elapsed = max(1e-6, time.perf_counter() - self._wall_t0)
                self.metrics.process_fps = self.metrics.frames_inferred / elapsed

                if realtime:
                    # Pace near sample interval
                    time.sleep(max(0.0, (1.0 / sample_fps) - (infer_ms / 1000.0)))

        finally:
            end_t = end_s if end_s is not None else (self.source.duration_s or 0.0)
            # Expire remaining tracks (clears overlays)
            for exp in self.lifecycle.tick(end_t + settings.lost_ttl_s + 0.1, set()):
                self.tax.invalidate_track(int(exp["track_id"]))
                self._plated_tracks.discard(int(exp["track_id"]))
                self._emit(exp)
            self._emit(
                {
                    "type": "session_end",
                    "mediaTime_s": round(end_t, 4),
                    "metrics": self.metrics.as_dict(),
                    "perf": self.perf.snapshot(),
                }
            )
            self._running = False
            self.source.close()

        return self.metrics

    def stop(self) -> None:
        self._running = False
