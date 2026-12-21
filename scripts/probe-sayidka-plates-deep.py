"""Deep OCR probe on Sayidka plated tracks — raw OCR then registry resolve."""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "vision-worker"))

import cv2  # noqa: E402

from vision_worker.plates import (  # noqa: E402
    PlateReader,
    plate_crops_with_meta,
    resolve_ocr_against_registry,
)

SCENE = ROOT / "data/object-store/videos/vscn-b716cec8-0913-4fde-a483-f80338c95c9d"
VIDEO = SCENE / "original.mp4"
TRACKS = json.loads((SCENE / "tracks.json").read_text(encoding="utf-8"))
REG = ["M68801", "M7A937", "AI-5370", "AI5370"]
OUT = ROOT / "data/validation-sayidka"
OUT.mkdir(parents=True, exist_ok=True)


def main() -> None:
    reader = PlateReader()
    cap = cv2.VideoCapture(str(VIDEO))
    fps = float(cap.get(cv2.CAP_PROP_FPS) or 30)
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 1920)
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 1080)
    print("engine", reader.engine, "fps", fps)
    results = []

    for tid in (35, 41, 101):
        tr = next(t for t in TRACKS["tracks"] if t["track_id"] == tid)
        print("===", tid, tr.get("plate"), "nframes", len(tr["frames"]))
        ranked = sorted(
            tr["frames"],
            key=lambda f: float(f["bbox"]["w"]) * float(f["bbox"]["h"]),
            reverse=True,
        )[:5]
        # Always include evidence frame
        ev = tr.get("plate_evidence") or {}
        if ev.get("time_s") is not None:
            ranked = [{"time_s": ev["time_s"], "frame": ev.get("frame"), "bbox": ev.get("bbox")}] + ranked

        seen = set()
        for fr in ranked:
            t = float(fr["time_s"])
            if t in seen:
                continue
            seen.add(t)
            fi = int(fr.get("frame") or int(t * fps)) - 1
            bb = fr.get("bbox_raw") or fr.get("bbox") or {}
            if not bb:
                continue
            cap.set(cv2.CAP_PROP_POS_FRAMES, max(0, fi))
            ok, frame = cap.read()
            if not ok:
                continue
            x1 = float(bb["x"]) * width
            y1 = float(bb["y"]) * height
            x2 = x1 + float(bb["w"]) * width
            y2 = y1 + float(bb["h"]) * height
            best = None
            for i, (crop, meta_bb) in enumerate(plate_crops_with_meta(frame, x1, y1, x2, y2)[:5]):
                path = OUT / f"deep_tid{tid}_t{t:.1f}_c{i}.jpg"
                cv2.imencode(".jpg", crop)[1].tofile(str(path))
                text, conf = reader.read_crop(crop, registry=None)
                if not text:
                    continue
                hit = resolve_ocr_against_registry(text, REG)
                best = {"raw": text, "conf": conf, "resolved": hit, "crop": path.name, "plate_bbox": meta_bb}
                print(f"  t={t:.1f} crop{i} raw={text!r} conf={conf:.3f} resolved={hit}")
                break
            if not best:
                print(f"  t={t:.1f} no OCR")
            results.append({"trackId": tid, "stored": tr.get("plate"), "time_s": t, "ocr": best})

    (OUT / "deep_ocr.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
    print("wrote", OUT / "deep_ocr.json")
    cap.release()


if __name__ == "__main__":
    main()
