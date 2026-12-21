from __future__ import annotations

import json
import time
from collections import defaultdict
from pathlib import Path
from typing import Any, Callable

import cv2

from .device import resolve_device
from .models import get_yolo
from .perf import PerfCounters
from .plates import (
    PlateReader,
    format_plate,
    majority_plates,
    plate_crops_with_meta,
    plate_owner_track,
    resolve_ocr_against_registry,
)
from .smooth import rts_smooth_track, split_track_segments

VEHICLE_CLS = {2: "car", 3: "motorcycle", 5: "bus", 7: "truck"}

ProgressCb = Callable[[float, str, dict | None], None]

# Process-wide OCR reader — never reload EasyOCR/Paddle per job
_READER: PlateReader | None = None


def _reader() -> PlateReader:
    global _READER
    if _READER is None:
        _READER = PlateReader()
    return _READER


def _checkpoint_path(scene_id: str | None, video_path: Path) -> Path:
    base = Path(__file__).resolve().parents[1] / ".checkpoints"
    base.mkdir(parents=True, exist_ok=True)
    name = scene_id or video_path.stem
    return base / f"{name}.json"


def _load_checkpoint(path: Path) -> dict[str, Any] | None:
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and "frame_i" in data:
            return data
    except Exception:
        return None
    return None


def _save_checkpoint(path: Path, payload: dict[str, Any]) -> None:
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload), encoding="utf-8")
    tmp.replace(path)


def analyze_video(
    video_path: str | Path,
    *,
    settings: dict[str, Any] | None = None,
    on_progress: ProgressCb | None = None,
    registry_plates: list[str] | None = None,
    scene_id: str | None = None,
    resume_cursor: dict[str, Any] | None = None,
) -> dict[str, Any]:
    settings = settings or {}
    registry_plates = registry_plates or []
    device = resolve_device(str(settings.get("device") or "auto"))
    conf = float(settings.get("confThreshold") or 0.35)
    imgsz = int(settings.get("imgsz") or 512)
    sample_fps = float(settings.get("sampleFps") or 3.0)
    sample_fps = max(1.0, min(15.0, sample_fps))
    model_name = str(settings.get("vehicleModel") or "yolo11n.pt")
    backend_pref = str(settings.get("inferenceBackend") or "auto")
    tracker_name = "bytetrack.yaml" if settings.get("tracker", "bytetrack") == "bytetrack" else "botsort.yaml"

    video_path = Path(video_path)
    perf = PerfCounters(sample_fps=sample_fps, imgsz=imgsz, device=device)
    model, resolved_model, backend = get_yolo(model_name, device=device, backend=backend_pref)
    perf.backend = backend
    perf.model = resolved_model
    reader = _reader()

    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"Cannot open video: {video_path}")
    fps = float(cap.get(cv2.CAP_PROP_FPS) or 25.0)
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    total_hint = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    perf.video_fps = fps
    # Sample stride: e.g. 25fps video @ 3 sampleFps => every ~8 frames
    stride = max(1, int(round(fps / sample_fps)))

    ckpt_path = _checkpoint_path(scene_id, video_path)
    raw_by_track: dict[int, list[dict[str, Any]]] = defaultdict(list)
    plate_votes: dict[int, list[tuple[str, float]]] = defaultdict(list)
    # OCR hit moment per track — UI binds GREEN/RED only near this car/time (not largest bbox)
    plate_evidence_by_tid: dict[int, dict[str, Any]] = {}
    frame_i = 0
    thumb = None
    start_frame = 0

    ckpt = _load_checkpoint(ckpt_path)
    if resume_cursor and isinstance(resume_cursor.get("frame"), int):
        start_frame = max(start_frame, int(resume_cursor["frame"]))
    if ckpt and int(ckpt.get("frame_i") or 0) > start_frame:
        start_frame = int(ckpt["frame_i"])
        for tid_s, frames in (ckpt.get("raw_by_track") or {}).items():
            raw_by_track[int(tid_s)] = frames
        for tid_s, votes in (ckpt.get("plate_votes") or {}).items():
            plate_votes[int(tid_s)] = [(str(t), float(c)) for t, c in votes]
        for tid_s, ev in (ckpt.get("plate_evidence_by_tid") or {}).items():
            if isinstance(ev, dict):
                plate_evidence_by_tid[int(tid_s)] = ev
        print(f"resuming from checkpoint frame={start_frame}", flush=True)

    if start_frame > 0:
        cap.set(cv2.CAP_PROP_POS_FRAMES, start_frame)
        frame_i = start_frame

    last_ckpt_at = time.perf_counter()

    while True:
        t_dec = time.perf_counter()
        ok, frame = cap.read()
        perf.decode_s += time.perf_counter() - t_dec
        if not ok:
            break
        perf.frames_total += 1

        if thumb is None and frame_i >= int(fps):
            # Avoid full-frame copy — downscale for thumbnail later
            thumb = cv2.resize(frame, (min(640, width or 640), int((min(640, width or 640) / max(1, width)) * height)))

        # Decode every frame (cheap vs inference) but only infer on sample stride — ByteTrack persist keeps IDs
        if frame_i % stride != 0:
            frame_i += 1
            if on_progress and frame_i % max(25, stride * 5) == 0:
                pct = min(92.0, 100.0 * frame_i / max(1, total_hint or frame_i))
                on_progress(
                    pct,
                    f"frame {frame_i}/{total_hint or '?'} (sample {sample_fps}fps)",
                    {"frame": frame_i, "stride": stride},
                )
            continue

        t_inf = time.perf_counter()
        results = model.track(
            frame,
            persist=True,
            tracker=tracker_name,
            verbose=False,
            classes=list(VEHICLE_CLS.keys()),
            conf=conf,
            imgsz=imgsz,
            device=device,
        )
        perf.infer_s += time.perf_counter() - t_inf
        perf.frames_inferred += 1

        ocr_candidates: list[tuple[float, float, int, float, float, float, float]] = []
        if results and results[0].boxes is not None and len(results[0].boxes):
            boxes = results[0].boxes
            for i in range(len(boxes)):
                xyxy = boxes.xyxy[i].cpu().numpy()
                score = float(boxes.conf[i].cpu().numpy())
                cls_id = int(boxes.cls[i].cpu().numpy())
                tid = int(boxes.id[i].cpu().numpy()) if boxes.id is not None else (900000 + i)
                x1, y1, x2, y2 = map(float, xyxy)
                x1, y1 = max(0.0, x1), max(0.0, y1)
                x2, y2 = min(float(width), x2), min(float(height), y2)
                bw, bh = max(1.0, x2 - x1), max(1.0, y2 - y1)
                bbox = {"x": x1 / width, "y": y1 / height, "w": bw / width, "h": bh / height}
                raw_by_track[tid].append(
                    {
                        "frame": frame_i + 1,
                        "time_s": round(frame_i / fps, 4),
                        "bbox": bbox,
                        "confidence": round(score, 4),
                        "class": VEHICLE_CLS.get(cls_id, "vehicle"),
                    }
                )
                # Larger / higher-conf boxes first for OCR
                if bw >= 90 and bh >= 70:
                    ocr_candidates.append((bw * bh, score, tid, x1, y1, x2, y2))

            # OCR ASAP on large readable vehicles every sample frame (fixes 1–2s late labels).
            # Tiny distant boxes stay lightly throttled to keep CPU jobs tractable.
            ocr_every = max(1, int(round(sample_fps)))
            ocr_candidates.sort(reverse=True)
            unread = [
                c
                for c in ocr_candidates
                if not any(t for t, _ in plate_votes.get(c[2], []))
            ]
            large = [c for c in unread if c[0] >= (width * height * 0.04)]
            if large:
                queue = large[:3]
            elif unread and (frame_i // stride) % ocr_every == 0:
                queue = unread[:1]
            else:
                queue = []
            if queue:
                # All vehicle boxes this frame — for plate→track ownership
                frame_boxes = [
                    (
                        c[2],
                        {
                            "x": c[3] / max(1.0, float(width)),
                            "y": c[4] / max(1.0, float(height)),
                            "w": (c[5] - c[3]) / max(1.0, float(width)),
                            "h": (c[6] - c[4]) / max(1.0, float(height)),
                        },
                    )
                    for c in ocr_candidates
                ]
                t_ocr = time.perf_counter()
                for _, _, tid, x1, y1, x2, y2 in queue:
                    crop_meta = plate_crops_with_meta(frame, x1, y1, x2, y2)
                    if not crop_meta:
                        plate_votes[tid].append(("", 0.0))
                        continue
                    perf.frames_ocr += 1
                    hit_plate = None
                    hit_conf = 0.0
                    hit_plate_bbox = None
                    for crop, plate_bb in crop_meta[:4]:
                        plate, pconf = reader.read_crop(crop, registry=registry_plates)
                        perf.ocr_crops += 1
                        if not plate:
                            continue
                        hit = resolve_ocr_against_registry(plate, registry_plates)
                        if hit:
                            hit_plate, hit_conf = format_plate(hit), max(pconf, 0.35)
                            hit_plate_bbox = plate_bb
                            break
                    if hit_plate:
                        # Rebind to the vehicle whose box actually contains the plate ROI
                        owner = tid
                        if hit_plate_bbox:
                            rebound = plate_owner_track(hit_plate_bbox, frame_boxes)
                            if rebound is not None:
                                owner = rebound
                        plate_votes[owner].append((hit_plate, hit_conf))
                        # Bind plate evidence to this exact OCR car/frame — not later exit peak
                        if owner not in plate_evidence_by_tid:
                            nw = max(1e-6, float(width))
                            nh = max(1e-6, float(height))
                            # Prefer owner's box if rebound; else OCR'd vehicle box
                            owner_box = next((b for ot, b in frame_boxes if ot == owner), None)
                            if owner_box is None:
                                owner_box = {
                                    "x": x1 / nw,
                                    "y": y1 / nh,
                                    "w": (x2 - x1) / nw,
                                    "h": (y2 - y1) / nh,
                                }
                            evidence = {
                                "time_s": round(frame_i / fps, 4) if fps else 0.0,
                                "frame": frame_i + 1,
                                "bbox": dict(owner_box),
                            }
                            if hit_plate_bbox:
                                evidence["plate_bbox"] = dict(hit_plate_bbox)
                            plate_evidence_by_tid[owner] = evidence
                    else:
                        # Empty sentinel — do NOT store TC375/F3CLJ1-style junk labels
                        plate_votes[tid].append(("", 0.0))
                perf.ocr_s += time.perf_counter() - t_ocr

        frame_i += 1
        if frame_i % max(10, stride) == 0:
            perf.note_rss()
        if on_progress and frame_i % max(20, stride * 3) == 0:
            pct = min(92.0, 100.0 * frame_i / max(1, total_hint or frame_i))
            on_progress(
                pct,
                f"frame {frame_i}/{total_hint or '?'} · {perf.frames_inferred} AI · {backend}",
                {"frame": frame_i, "inferred": perf.frames_inferred, "stride": stride},
            )

        # Persistent checkpoint every ~20s wall time
        if time.perf_counter() - last_ckpt_at > 20:
            _save_checkpoint(
                ckpt_path,
                {
                    "frame_i": frame_i,
                    "raw_by_track": {str(k): v for k, v in raw_by_track.items()},
                    "plate_votes": {str(k): v for k, v in plate_votes.items()},
                    "plate_evidence_by_tid": {str(k): v for k, v in plate_evidence_by_tid.items()},
                    "sample_fps": sample_fps,
                    "stride": stride,
                },
            )
            last_ckpt_at = time.perf_counter()
            if on_progress:
                on_progress(
                    min(92.0, 100.0 * frame_i / max(1, total_hint or frame_i)),
                    f"checkpoint @ frame {frame_i}",
                    {"frame": frame_i, "checkpoint": True},
                )

    cap.release()

    # Rescue pass: re-OCR largest frame per track that still lacks a registry plate
    if registry_plates and raw_by_track:
        if on_progress:
            on_progress(93.0, "Plate rescue OCR on largest vehicles", {"rescue": True})
        cap = cv2.VideoCapture(str(video_path))
        rescue_targets: list[tuple[float, int, int, dict[str, Any]]] = []
        for tid, frames in raw_by_track.items():
            if any(t for t, _ in plate_votes.get(tid, [])):
                continue
            if len(frames) < 2:
                continue
            best = max(frames, key=lambda f: float(f["bbox"]["w"]) * float(f["bbox"]["h"]))
            area = float(best["bbox"]["w"]) * float(best["bbox"]["h"])
            if area < 0.05:
                continue
            rescue_targets.append((area, tid, int(best["frame"]) - 1, best["bbox"]))
        rescue_targets.sort(reverse=True)
        t_rescue = time.perf_counter()
        for _, tid, fi, bb in rescue_targets[:12]:
            cap.set(cv2.CAP_PROP_POS_FRAMES, max(0, fi))
            ok, frame = cap.read()
            if not ok:
                continue
            x1 = float(bb["x"]) * width
            y1 = float(bb["y"]) * height
            x2 = x1 + float(bb["w"]) * width
            y2 = y1 + float(bb["h"]) * height
            crop_meta = plate_crops_with_meta(frame, x1, y1, x2, y2)
            for crop, plate_bb in crop_meta[:4]:
                plate, pconf = reader.read_crop(crop, registry=registry_plates)
                perf.ocr_crops += 1
                if not plate:
                    continue
                hit = resolve_ocr_against_registry(plate, registry_plates)
                if hit:
                    plate_votes[tid] = [(format_plate(hit), max(pconf, 0.4))]
                    if tid not in plate_evidence_by_tid:
                        evidence = {
                            "time_s": round(fi / fps, 4) if fps else 0.0,
                            "frame": fi + 1,
                            "bbox": dict(bb),
                        }
                        if plate_bb:
                            evidence["plate_bbox"] = dict(plate_bb)
                        plate_evidence_by_tid[tid] = evidence
                    print(f"rescue tid={tid} frame={fi+1} plate={hit}", flush=True)
                    break
        perf.ocr_s += time.perf_counter() - t_rescue
        cap.release()

    plates = majority_plates(plate_votes, registry=registry_plates)

    tracks_raw = []
    tracks_smooth = []
    next_split_id = max(raw_by_track.keys(), default=0) + 1000
    for tid, frames in raw_by_track.items():
        if len(frames) < 2:
            continue
        avg_w = sum(f["bbox"]["w"] for f in frames) / len(frames)
        if avg_w < 0.01 or avg_w > 0.95:
            continue
        plate_info = plates.get(tid)
        # With a registry: only publish plates that reconciled — never show TC375/F3CLJ1
        pub_plate = None
        pub_conf = None
        pub_votes = 0
        pub_cands: dict[str, Any] = {}
        base_evidence = None
        if plate_info:
            raw_plate = plate_info.get("plate")
            if registry_plates:
                hit = resolve_ocr_against_registry(str(raw_plate or ""), registry_plates)
                if hit:
                    pub_plate = format_plate(hit)
                    pub_conf = plate_info.get("confidence")
                    pub_votes = plate_info.get("votes") or 0
                    pub_cands = plate_info.get("candidates") or {}
            else:
                pub_plate = raw_plate
                pub_conf = plate_info.get("confidence")
                pub_votes = plate_info.get("votes") or 0
                pub_cands = plate_info.get("candidates") or {}
        if pub_plate:
            # Prefer the real OCR hit moment; fall back to a mid-track readable frame (not exit peak)
            base_evidence = plate_evidence_by_tid.get(tid)
            if not base_evidence:
                usable = [
                    f
                    for f in frames
                    if 0.05 < float(f["bbox"]["x"]) < 0.85
                    and float(f["bbox"]["x"]) + float(f["bbox"]["w"]) < 0.97
                ] or frames
                mid_t = (usable[0]["time_s"] + usable[-1]["time_s"]) / 2
                best_fr = min(usable, key=lambda f: abs(float(f["time_s"]) - mid_t))
                base_evidence = {
                    "time_s": best_fr.get("time_s"),
                    "frame": best_fr.get("frame"),
                    "bbox": dict(best_fr.get("bbox") or {}),
                }

        # Split ByteTrack IDs that span multi-second holes (different physical vehicles).
        segments = split_track_segments(frames, max_gap_s=2.0)
        if not segments:
            continue
        for seg_i, seg in enumerate(segments):
            out_tid = tid if seg_i == 0 else next_split_id
            if seg_i > 0:
                next_split_id += 1
            seg_plate = None
            seg_conf = None
            seg_votes = 0
            seg_cands: dict[str, Any] = {}
            seg_evidence = None
            if pub_plate and base_evidence and isinstance(base_evidence.get("time_s"), (int, float)):
                ev_t = float(base_evidence["time_s"])
                seg_t0 = float(seg[0]["time_s"])
                seg_t1 = float(seg[-1]["time_s"])
                if seg_t0 - 0.05 <= ev_t <= seg_t1 + 0.05:
                    seg_plate = pub_plate
                    seg_conf = pub_conf
                    seg_votes = pub_votes
                    seg_cands = pub_cands
                    seg_evidence = base_evidence
            meta = {
                "track_id": out_tid,
                "class": seg[0]["class"],
                "plate": seg_plate,
                "plate_confidence": seg_conf,
                "plate_votes": seg_votes,
                "ocr_candidates": seg_cands,
                "plate_evidence": seg_evidence,
                "tax_status": None,
                "license_status": None,
                "establishes_violation": False,
                "bytetrack_id": tid,
                "segment_index": seg_i,
            }
            tracks_raw.append({**meta, "frames": seg})
            # Densify only within one sample stride — never fill multi-second holes
            stride_frames = max(2, int(round(fps / max(1.0, float(settings.get("sampleFps") or 2.0)))))
            smoothed = rts_smooth_track(seg, max_gap=stride_frames + 1)
            tracks_smooth.append({**meta, "frames": smoothed})

    duration_s = round(frame_i / fps, 3) if fps else 0.0
    recognized = sum(1 for t in tracks_smooth if t.get("plate"))
    total_tracks = len(tracks_smooth)
    perf_snap = perf.snapshot()
    payload = {
        "version": 1,
        "source": "recorded",
        "establishes_violation": False,
        "fps": fps,
        "frame_count": frame_i,
        "duration_s": duration_s,
        "width": width,
        "height": height,
        "models": {
            "vehicle": resolved_model,
            "tracker": settings.get("tracker", "bytetrack"),
            "ocr": reader.engine,
            "device": device,
            "backend": backend,
            "sampleFps": sample_fps,
            "imgsz": imgsz,
        },
        "stats": {
            "tracks_total": total_tracks,
            "tracks_with_plate": recognized,
            "plate_success_rate": round(recognized / total_tracks, 4) if total_tracks else None,
            "processing_seconds": perf_snap["processing_seconds"],
            "ai_frames_per_second": perf_snap["ai_frames_per_second"],
            "frames_inferred": perf.frames_inferred,
            "sample_fps": sample_fps,
        },
        "perf": perf_snap,
        "tracks": tracks_smooth,
    }
    raw_payload = {
        **payload,
        "tracks": tracks_raw,
        "note": "raw unsmoothed detections for verification",
    }
    if on_progress:
        on_progress(96.0, "smoothing complete", {"frame": frame_i})

    # Keep checkpoint until worker.complete succeeds — delete via clear_checkpoint()
    return {
        "tracks": payload,
        "raw": raw_payload,
        "thumbnail_bgr": thumb,
        "stats": payload["stats"],
        "perf": perf_snap,
        "checkpoint_path": str(ckpt_path),
        "meta": {
            "duration": duration_s,
            "fps": fps,
            "width": width,
            "height": height,
            "processingDevice": device,
            "totalVehicles": total_tracks,
            "recognizedPlates": recognized,
            "recognitionRate": payload["stats"]["plate_success_rate"],
            "sampleFps": sample_fps,
            "inferenceBackend": backend,
        },
    }


def clear_checkpoint(path: str | Path | None) -> None:
    if not path:
        return
    try:
        p = Path(path)
        if p.is_file():
            p.unlink()
    except Exception:
        pass
