"""
Vehicle detection and tracking only: YOLO + ByteTrack over a sampled video.

No plate detection and no OCR. The output keeps the existing tracks.json shape
(tracks[].frames[] with normalised bbox) and adds a stable per-class label and an
display colour. Red (INSPECT) means the detection is uncertain and a person could
look. It never means an offence.
"""
from __future__ import annotations

import statistics
import tempfile
import time
from collections import defaultdict
from pathlib import Path
from typing import Any, Callable

import cv2

from . import vehicle_types
from .device import resolve_device
from .models import get_yolo

# COCO ids. There is no three-wheeler (Bajaj) class in COCO.
COCO_VEHICLES = {1: "bicycle", 2: "car", 3: "motorcycle", 5: "bus", 7: "truck"}
# A scene operator may rename these model classes, e.g. {"truck": "bajaj"}.
MAPPABLE_TARGETS = {"bajaj", "car", "bus", "truck", "motorcycle", "bicycle"}

ONNX_EXPORT_IMGSZ = 512
MIN_SAMPLES = 3
# A track whose box jumps this far between samples is a different vehicle (scene cut).
MAX_CENTER_JUMP = 0.25

ProgressCb = Callable[[float, str, dict | None], None]


class VideoRejected(RuntimeError):
    """The video itself is unusable. Retrying will not help."""


def _clamp(value: Any, low: float, high: float, default: float) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    return max(low, min(high, number))


def _tracker_yaml(directory: str, tracker: str, high: float, buffer_updates: int) -> str:
    lines = [
        f"tracker_type: {'botsort' if tracker == 'botsort' else 'bytetrack'}",
        f"track_high_thresh: {high}",
        "track_low_thresh: 0.1",
        f"new_track_thresh: {high}",
        f"track_buffer: {buffer_updates}",
        "match_thresh: 0.85",
        "fuse_score: true",
    ]
    if tracker == "botsort":
        lines += ["gmc_method: sparseOptFlow", "proximity_thresh: 0.5", "appearance_thresh: 0.25", "with_reid: false"]
    path = Path(directory) / "tracker.yaml"
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return str(path)


def _split(samples: list[dict[str, Any]], max_gap_s: float, cuts: list[float]) -> list[list[dict[str, Any]]]:
    """Break one tracker id where it was lost too long, teleported, or the shot changed."""
    segments: list[list[dict[str, Any]]] = [[samples[0]]]
    for previous, current in zip(samples, samples[1:]):
        a, b = previous["bbox"], current["bbox"]
        jump = abs((a["x"] + a["w"] / 2) - (b["x"] + b["w"] / 2)) + abs((a["y"] + a["h"] / 2) - (b["y"] + b["h"] / 2))
        cut = any(previous["time_s"] < c <= current["time_s"] for c in cuts)
        if cut or current["time_s"] - previous["time_s"] > max_gap_s or jump > MAX_CENTER_JUMP:
            segments.append([current])
        else:
            segments[-1].append(current)
    return segments


def build_tracks(
    raw: dict[int, list[dict[str, Any]]],
    *,
    class_map: dict[str, str],
    inspect_below: float,
    max_gap_s: float,
    cuts: list[float] | None = None,
) -> list[dict[str, Any]]:
    """Turn per-id samples into labelled tracks with one stable class each (no label flicker)."""
    segments: list[list[dict[str, Any]]] = []
    for samples in raw.values():
        for segment in _split(samples, max_gap_s, cuts or []):
            if len(segment) >= MIN_SAMPLES:
                segments.append(segment)
    segments.sort(key=lambda s: (s[0]["time_s"], s[0]["bbox"]["x"]))

    counters: dict[str, int] = defaultdict(int)
    tracks: list[dict[str, Any]] = []
    for index, segment in enumerate(segments, start=1):
        votes: dict[str, float] = defaultdict(float)
        for sample in segment:
            votes[sample["model_class"]] += sample["confidence"]
        model_class = max(votes, key=votes.get)  # type: ignore[arg-type]
        shown = class_map.get(model_class, model_class)
        counters[shown] += 1
        median = statistics.median(s["confidence"] for s in segment)
        # Decided once per vehicle, so the colour never flickers between frames.
        uncertain = median < inspect_below
        tracks.append(
            {
                "track_id": index,
                "label": f"{shown.upper()}-{counters[shown]:03d}",
                "class": shown,
                "model_class": model_class,
                "mapped": shown != model_class,
                "status": "INSPECT" if uncertain else "NORMAL",
                "color": "RED" if uncertain else "GREEN",
                "reason": "LOW_CONFIDENCE" if uncertain else None,
                "confidence": round(median, 4),
                "first_s": segment[0]["time_s"],
                "last_s": segment[-1]["time_s"],
                "establishes_violation": False,
                "frames": [
                    {"frame": s["frame"], "time_s": s["time_s"], "bbox": s["bbox"], "confidence": s["confidence"]}
                    for s in segment
                ],
            }
        )
    return tracks


def analyze_video(
    video_path: str | Path,
    *,
    settings: dict[str, Any] | None = None,
    on_progress: ProgressCb | None = None,
) -> dict[str, Any]:
    settings = settings or {}
    device = resolve_device(str(settings.get("device") or "cpu"))
    conf = _clamp(settings.get("confThreshold"), 0.1, 0.95, 0.25)
    iou = _clamp(settings.get("iouThreshold"), 0.1, 0.9, 0.5)
    imgsz = int(_clamp(settings.get("imgsz"), 320, 960, ONNX_EXPORT_IMGSZ))
    sample_fps = _clamp(settings.get("sampleFps"), 1.0, 15.0, 10.0)
    inspect_below = _clamp(settings.get("inspectionConfidence"), 0.0, 1.0, 0.35)
    timeout_s = _clamp(settings.get("trackTimeoutSec"), 0.3, 10.0, 1.5)
    max_duration = _clamp(settings.get("maxDurationSec"), 5.0, 7200.0, 1800.0)
    tracker = "botsort" if settings.get("tracker") == "botsort" else "bytetrack"
    class_map = {
        str(k): str(v)
        for k, v in (settings.get("classMap") or {}).items()
        if str(k) in COCO_VEHICLES.values() and str(v) in MAPPABLE_TARGETS
    }

    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise VideoRejected("This file could not be opened as a video")
    fps = float(cap.get(cv2.CAP_PROP_FPS) or 25.0)
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    if width < 160 or height < 120:
        cap.release()
        raise VideoRejected(f"Video is too small to analyse ({width}x{height})")
    if total and total / fps > max_duration:
        cap.release()
        raise VideoRejected(f"Video is {total / fps:.0f} s long; the limit is {max_duration:.0f} s")

    stride = max(1, int(round(fps / sample_fps)))
    effective_fps = fps / stride
    # The ONNX export has a fixed input size, so any other size runs on torch.
    backend = str(settings.get("inferenceBackend") or "auto")
    if imgsz != ONNX_EXPORT_IMGSZ:
        backend = "torch"
    model, resolved, used = get_yolo(str(settings.get("vehicleModel") or "yolo11n"), device=device, backend=backend)
    model.predictor = None  # a cached model must not carry track ids over from the previous job

    raw: dict[int, list[dict[str, Any]]] = defaultdict(list)
    thumbnail = None
    previous_hist = None
    cuts: list[float] = []  # shot changes: a vehicle identity must not survive one
    frame_index = 0
    inferred = 0
    infer_seconds = 0.0
    started = time.perf_counter()

    with tempfile.TemporaryDirectory(prefix="somgov-tracker-") as tmp:
        tracker_file = _tracker_yaml(tmp, tracker, conf, max(2, int(round(timeout_s * effective_fps))))
        while True:
            if frame_index % stride:
                if not cap.grab():  # skipped frames are not decoded to pixels
                    break
                frame_index += 1
                continue
            ok, frame = cap.read()
            if not ok:
                break
            if thumbnail is None and frame_index >= int(fps):
                thumb_w = min(640, width)
                thumbnail = cv2.resize(frame, (thumb_w, int(thumb_w * height / width)))

            hsv = cv2.cvtColor(cv2.resize(frame, (160, 90)), cv2.COLOR_BGR2HSV)
            hist = cv2.calcHist([hsv], [0, 1], None, [32, 32], [0, 180, 0, 256])
            cv2.normalize(hist, hist)
            if previous_hist is not None and cv2.compareHist(previous_hist, hist, cv2.HISTCMP_CORREL) < 0.6:
                cuts.append(round(frame_index / fps, 3))
            previous_hist = hist

            t0 = time.perf_counter()
            result = model.track(
                frame,
                persist=True,
                tracker=tracker_file,
                classes=list(COCO_VEHICLES),
                conf=min(conf, 0.15),  # weak boxes may continue a track, only strong ones start it
                iou=iou,
                agnostic_nms=True,  # one box per vehicle, even when two classes both fire
                imgsz=imgsz,
                device=device,
                verbose=False,
            )[0]
            infer_seconds += time.perf_counter() - t0
            inferred += 1

            boxes = result.boxes
            if boxes is not None and boxes.id is not None:
                for xyxy, score, cls, track_id in zip(
                    boxes.xyxy.tolist(), boxes.conf.tolist(), boxes.cls.tolist(), boxes.id.tolist()
                ):
                    x1, y1 = max(0.0, xyxy[0]), max(0.0, xyxy[1])
                    x2, y2 = min(float(width), xyxy[2]), min(float(height), xyxy[3])
                    if x2 - x1 < 8 or y2 - y1 < 8:
                        continue
                    raw[int(track_id)].append(
                        {
                            "frame": frame_index + 1,
                            "time_s": round(frame_index / fps, 3),
                            "bbox": {
                                "x": round(x1 / width, 4),
                                "y": round(y1 / height, 4),
                                "w": round((x2 - x1) / width, 4),
                                "h": round((y2 - y1) / height, 4),
                            },
                            "confidence": round(float(score), 4),
                            "model_class": COCO_VEHICLES.get(int(cls), "car"),
                        }
                    )
            frame_index += 1
            if on_progress and inferred % 20 == 0:
                pct = min(90.0, 90.0 * frame_index / max(1, total or frame_index))
                on_progress(pct, f"Detecting vehicles · frame {frame_index} of {total or '?'}", {"frame": frame_index})
    cap.release()

    if not inferred:
        raise VideoRejected("No frames could be read from this video")

    tracks = build_tracks(raw, class_map=class_map, inspect_below=inspect_below, max_gap_s=timeout_s, cuts=cuts)
    if settings.get("nameVehicleTypes", True) and vehicle_types.available():
        def naming(done: int, of: int) -> None:
            if on_progress:
                on_progress(90.0 + done / of, f"Naming vehicle types · {done} of {of}", None)

        try:
            vehicle_types.name_tracks(video_path, tracks, fps=fps, on_progress=naming)
        except Exception as exc:  # noqa: BLE001 - names are extra; never lose the detections over them
            print(f"vehicle type naming skipped: {exc}", flush=True)
    by_class: dict[str, int] = defaultdict(int)
    for track in tracks:
        by_class[track["class"]] += 1
    elapsed = time.perf_counter() - started
    duration = round(frame_index / fps, 3)
    stats = {
        "tracks_total": len(tracks),
        "tracks_inspect": sum(1 for t in tracks if t["status"] == "INSPECT"),
        "by_class": dict(by_class),
        "frames_inferred": inferred,
        "sample_fps": round(effective_fps, 2),
        "processing_seconds": round(elapsed, 1),
        "ai_frames_per_second": round(inferred / infer_seconds, 2) if infer_seconds else None,
    }
    payload = {
        "version": 2,
        "kind": "vehicle-detection",
        "source": "recorded",
        "establishes_violation": False,
        "fps": fps,
        "frame_count": frame_index,
        "duration_s": duration,
        "width": width,
        "height": height,
        "sample_fps": round(effective_fps, 2),
        "models": {
            "vehicle": Path(resolved).name,
            "tracker": tracker,
            "device": device,
            "backend": used,
            "imgsz": imgsz,
            "conf": conf,
            "iou": iou,
        },
        "class_map": class_map,
        "inspection": {"median_confidence_below": inspect_below},
        "shot_changes_s": cuts,
        "stats": stats,
        "tracks": tracks,
    }
    return {"tracks": payload, "stats": stats, "thumbnail_bgr": thumbnail}
