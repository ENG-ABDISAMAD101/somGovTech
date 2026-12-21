"""Recompute plate_bbox on Sayidka tracks using the tightened plate-panel detector."""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "vision-worker"))

import cv2  # noqa: E402
import numpy as np  # noqa: E402

from vision_worker.plates import detect_plate_panel_bbox  # noqa: E402

SCENE = ROOT / "data/object-store/videos/vscn-b716cec8-0913-4fde-a483-f80338c95c9d"
VIDEO = SCENE / "original.mp4"
TRACKS_PATH = SCENE / "tracks.json"
OUT = ROOT / "data/validation-sayidka"
OUT.mkdir(parents=True, exist_ok=True)


def bumper_fallback(bb: dict) -> dict:
    """Conservative lower-mid plate band inside the vehicle box (not canopy ads)."""
    return {
        "x": float(bb["x"]) + float(bb["w"]) * 0.22,
        "y": float(bb["y"]) + float(bb["h"]) * 0.58,
        "w": float(bb["w"]) * 0.56,
        "h": float(bb["h"]) * 0.14,
    }


def main() -> None:
    data = json.loads(TRACKS_PATH.read_text(encoding="utf-8"))
    cap = cv2.VideoCapture(str(VIDEO))
    fps = float(cap.get(cv2.CAP_PROP_FPS) or 30)
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 1920)
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 1080)

    for tr in data.get("tracks") or []:
        if not tr.get("plate"):
            continue
        ev = tr.get("plate_evidence") or {}
        bb = ev.get("bbox")
        if not bb:
            continue
        t_s = float(ev.get("time_s") or 0)
        fi = int(ev.get("frame") or int(t_s * fps)) - 1
        cap.set(cv2.CAP_PROP_POS_FRAMES, max(0, fi))
        ok, frame = cap.read()
        if not ok:
            continue
        x1 = int(float(bb["x"]) * width)
        y1 = int(float(bb["y"]) * height)
        x2 = int((float(bb["x"]) + float(bb["w"])) * width)
        y2 = int((float(bb["y"]) + float(bb["h"])) * height)
        x1, y1 = max(0, x1), max(0, y1)
        x2, y2 = min(width, x2), min(height, y2)
        veh = frame[y1:y2, x1:x2]
        panel = detect_plate_panel_bbox(veh) if veh.size else None
        if panel:
            px0, py0, px1, py1 = panel
            plate_bbox = {
                "x": (x1 + px0) / width,
                "y": (y1 + py0) / height,
                "w": max(1, px1 - px0) / width,
                "h": max(1, py1 - py0) / height,
            }
            source = "panel"
            crop = veh[py0:py1, px0:px1]
        else:
            plate_bbox = bumper_fallback(bb)
            source = "bumper_fallback"
            px = int(plate_bbox["x"] * width)
            py = int(plate_bbox["y"] * height)
            pw = int(plate_bbox["w"] * width)
            ph = int(plate_bbox["h"] * height)
            crop = frame[py : py + ph, px : px + pw]

        tr["plate_evidence"]["plate_bbox"] = plate_bbox
        tid = tr["track_id"]
        if crop is not None and crop.size:
            cv2.imencode(".jpg", crop)[1].tofile(str(OUT / f"track_{tid}_plate_fixed.jpg"))
        annotated = frame.copy()
        cv2.rectangle(annotated, (x1, y1), (x2, y2), (0, 165, 255), 2)
        px = int(plate_bbox["x"] * width)
        py = int(plate_bbox["y"] * height)
        pw = int(plate_bbox["w"] * width)
        ph = int(plate_bbox["h"] * height)
        cv2.rectangle(annotated, (px, py), (px + pw, py + ph), (0, 255, 0), 2)
        label = f"tid={tid} {tr.get('plate')} src={source}"
        cv2.putText(annotated, label, (x1, max(30, y1 - 8)), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255, 255, 255), 2)
        cv2.imencode(".jpg", annotated)[1].tofile(str(OUT / f"track_{tid}_annotated_fixed.jpg"))
        print(f"tid={tid} plate={tr.get('plate')} source={source} plate_bbox={plate_bbox}")

    TRACKS_PATH.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    print("updated", TRACKS_PATH)
    cap.release()


if __name__ == "__main__":
    main()
