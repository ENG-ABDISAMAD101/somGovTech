"""Sayidka real-video validation: vehicle crop, plate crop, OCR, track association, timeline.

Writes evidence under data/validation-sayidka/ — does NOT invent plates.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "vision-worker"))

import cv2  # noqa: E402

from vision_worker.plates import (  # noqa: E402
    PlateReader,
    detect_plate_panel_bbox,
    normalize_plate,
    plate_crops_with_meta,
    resolve_ocr_against_registry,
)

SCENE = ROOT / "data/object-store/videos/vscn-b716cec8-0913-4fde-a483-f80338c95c9d"
VIDEO = SCENE / "original.mp4"
TRACKS = SCENE / "tracks.json"
OUT = ROOT / "data/validation-sayidka"
OUT.mkdir(parents=True, exist_ok=True)

# Known registered plates for this demo scene (must match Mongo registry when live)
REGISTRY = ["M68801", "M7A937", "AI-5370", "AI5370"]


def main() -> None:
    data = json.loads(TRACKS.read_text(encoding="utf-8"))
    plated = [t for t in data.get("tracks") or [] if t.get("plate")]
    print(f"tracks={len(data.get('tracks') or [])} plated={len(plated)}")

    cap = cv2.VideoCapture(str(VIDEO))
    if not cap.isOpened():
        raise SystemExit(f"cannot open {VIDEO}")
    fps = float(cap.get(cv2.CAP_PROP_FPS) or 30)
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 1920)
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 1080)
    reader = PlateReader()
    print(f"ocr_engine={reader.engine} fps={fps} size={width}x{height}")

    evidence_rows = []
    timeline = []
    patched = 0

    for tr in plated:
        tid = tr["track_id"]
        plate = tr.get("plate")
        ev = tr.get("plate_evidence") or {}
        t_s = float(ev.get("time_s") or 0)
        frame_i = int(ev.get("frame") or int(t_s * fps)) - 1
        bb = ev.get("bbox") or {}
        if not bb:
            print(f"tid={tid} missing evidence bbox — skip")
            continue

        cap.set(cv2.CAP_PROP_POS_FRAMES, max(0, frame_i))
        ok, frame = cap.read()
        if not ok:
            print(f"tid={tid} cannot read frame {frame_i}")
            continue

        x1 = float(bb["x"]) * width
        y1 = float(bb["y"]) * height
        x2 = x1 + float(bb["w"]) * width
        y2 = y1 + float(bb["h"]) * height
        ix1, iy1, ix2, iy2 = map(int, [x1, y1, x2, y2])
        ix1, iy1 = max(0, ix1), max(0, iy1)
        ix2, iy2 = min(width, ix2), min(height, iy2)
        veh = frame[iy1:iy2, ix1:ix2]
        cv2.imencode(".jpg", frame)[1].tofile(str(OUT / f"track_{tid}_frame.jpg"))
        if veh.size:
            cv2.imencode(".jpg", veh)[1].tofile(str(OUT / f"track_{tid}_vehicle.jpg"))

        plate_bbox = None
        panel = detect_plate_panel_bbox(veh) if veh.size else None
        if panel:
            px0, py0, px1, py1 = panel
            crop = veh[py0:py1, px0:px1]
            cv2.imencode(".jpg", crop)[1].tofile(str(OUT / f"track_{tid}_plate.jpg"))
            plate_bbox = {
                "x": (ix1 + px0) / width,
                "y": (iy1 + py0) / height,
                "w": max(1, px1 - px0) / width,
                "h": max(1, py1 - py0) / height,
            }

        # Independent OCR — prove recognition without trusting stored text blindly
        ocr_text, ocr_conf = None, 0.0
        for crop, meta_bb in plate_crops_with_meta(frame, x1, y1, x2, y2)[:4]:
            text, conf = reader.read_crop(crop, registry=REGISTRY)
            if text:
                ocr_text, ocr_conf = text, conf
                if meta_bb and not plate_bbox:
                    plate_bbox = meta_bb
                break

        resolved = resolve_ocr_against_registry(ocr_text or "", REGISTRY) if ocr_text else None
        match = normalize_plate(resolved or "") == normalize_plate(str(plate or ""))
        print(
            f"tid={tid} stored={plate} ocr={ocr_text!r} conf={ocr_conf:.3f} "
            f"resolved={resolved} match={match} plate_bbox={bool(plate_bbox)}"
        )

        # Patch plate_bbox onto tracks.json evidence when detected
        if plate_bbox and isinstance(tr.get("plate_evidence"), dict):
            tr["plate_evidence"]["plate_bbox"] = plate_bbox
            patched += 1

        # Annotate frame
        annotated = frame.copy()
        cv2.rectangle(annotated, (ix1, iy1), (ix2, iy2), (0, 200, 255), 2)
        if plate_bbox:
            px = int(plate_bbox["x"] * width)
            py = int(plate_bbox["y"] * height)
            pw = int(plate_bbox["w"] * width)
            ph = int(plate_bbox["h"] * height)
            cv2.rectangle(annotated, (px, py), (px + pw, py + ph), (0, 255, 0), 2)
        label = f"tid={tid} {plate} ocr={ocr_text or '-'}"
        cv2.putText(annotated, label, (ix1, max(30, iy1 - 8)), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255, 255, 255), 2)
        cv2.imencode(".jpg", annotated)[1].tofile(str(OUT / f"track_{tid}_annotated.jpg"))

        evidence_rows.append(
            {
                "trackId": tid,
                "storedPlate": plate,
                "ocrText": ocr_text,
                "ocrConfidence": round(ocr_conf, 4),
                "registryResolved": resolved,
                "matchStored": match,
                "time_s": t_s,
                "frame": frame_i + 1,
                "vehicleBbox": bb,
                "plateBbox": plate_bbox,
                "vehicleCrop": f"track_{tid}_vehicle.jpg",
                "plateCrop": f"track_{tid}_plate.jpg" if plate_bbox else None,
                "frameImage": f"track_{tid}_frame.jpg",
                "annotated": f"track_{tid}_annotated.jpg",
            }
        )

    # Diagnostic timeline at 0.5s steps for plated tracks
    from collections import defaultdict

    # Minimal JS-equivalent: visibility = has frame sample within 1.0s and not exiting
    by_tid = {t["track_id"]: t for t in plated}
    for t in [x * 0.5 for x in range(0, int(data.get("duration_s", 37) * 2) + 1)]:
        for tid, tr in by_tid.items():
            frames = tr.get("frames") or []
            nearest = min(frames, key=lambda f: abs(float(f["time_s"]) - t), default=None)
            if not nearest or abs(float(nearest["time_s"]) - t) > 1.0:
                vehicle = False
            else:
                b = nearest.get("bbox_raw") or nearest.get("bbox") or {}
                area = float(b.get("w", 0)) * float(b.get("h", 0))
                cx = float(b.get("x", 0)) + float(b.get("w", 0)) / 2
                vehicle = area >= 0.025 and 0.12 <= cx <= 0.88
            ev = tr.get("plate_evidence") or {}
            ev_t = float(ev.get("time_s") or -999)
            dt = t - ev_t
            plate_det = bool(tr.get("plate") and vehicle and -0.12 <= dt <= 2.2)
            tax = "lookup" if tr.get("plate") and vehicle and dt >= -0.12 else None
            timeline.append(
                {
                    "timestamp": t,
                    "trackId": tid,
                    "vehicleDetected": vehicle,
                    "plateDetected": plate_det,
                    "ocrText": tr.get("plate") if plate_det else None,
                    "taxStatus": tax,
                    "visible": vehicle,
                }
            )

    if patched:
        TRACKS.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        print(f"patched plate_bbox onto {patched} tracks in tracks.json")

    report = {
        "sceneId": SCENE.name,
        "video": str(VIDEO),
        "ocrEngine": reader.engine,
        "registry": REGISTRY,
        "evidence": evidence_rows,
        "timelineSampleCount": len(timeline),
        "notes": [
            "taxStatus on disk is null; client POST /vision/tax-lookup assigns GREEN/RED/GRAY",
            "plateDetected uses OCR evidence window (≤2.2s) while vehicle remains visible",
            "OCR rows above are live re-reads from the recording — not hardcoded",
        ],
    }
    (OUT / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    (OUT / "timeline.json").write_text(json.dumps(timeline, indent=2), encoding="utf-8")

    # Markdown summary
    lines = [
        "# Sayidka tracking validation",
        "",
        f"- Scene: `{SCENE.name}`",
        f"- OCR engine: `{reader.engine}`",
        f"- Registry probes: {', '.join(REGISTRY)}",
        "",
        "## Evidence",
        "",
        "| trackId | stored | OCR | conf | resolved | match | plate_bbox |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    for r in evidence_rows:
        lines.append(
            f"| {r['trackId']} | {r['storedPlate']} | {r['ocrText'] or '-'} | "
            f"{r['ocrConfidence']} | {r['registryResolved'] or '-'} | {r['matchStored']} | "
            f"{'yes' if r['plateBbox'] else 'no'} |"
        )
    lines.extend(
        [
            "",
            "## Artifacts",
            "",
            "Per track: `track_<id>_frame.jpg`, `_vehicle.jpg`, `_plate.jpg`, `_annotated.jpg`",
            "",
            "Timeline: `timeline.json` (0.5s steps)",
            "",
        ]
    )
    (OUT / "REPORT.md").write_text("\n".join(lines), encoding="utf-8")
    print(f"wrote {OUT}")
    cap.release()


if __name__ == "__main__":
    main()
