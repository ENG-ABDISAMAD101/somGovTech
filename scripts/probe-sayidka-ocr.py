"""Offline probe: OCR plate crops from Sayidka frame ~23.5s where plates are visible."""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "vision-worker"))

import cv2  # noqa: E402

from vision_worker.plates import PlateReader, plate_crops_for_box  # noqa: E402

VIDEO = ROOT / "data/object-store/videos/vscn-b716cec8-0913-4fde-a483-f80338c95c9d/original.mp4"
OUT = ROOT / "data/debug-plates"
OUT.mkdir(parents=True, exist_ok=True)

cap = cv2.VideoCapture(str(VIDEO))
fps = float(cap.get(cv2.CAP_PROP_FPS) or 30)
# User screenshot around t=23.5s
frame_i = int(23.5 * fps)
cap.set(cv2.CAP_PROP_POS_FRAMES, frame_i)
ok, frame = cap.read()
cap.release()
if not ok:
    raise SystemExit(f"cannot read frame {frame_i}")

h, w = frame.shape[:2]
print(f"frame={frame_i} size={w}x{h} fps={fps}")
cv2.imencode(".jpg", frame)[1].tofile(str(OUT / f"frame_{frame_i}.jpg"))

# Rough ROIs from screenshot composition (normalized guesses for foreground Bajaj + SUV)
# Bajaj left-center, SUV right-center
guesses = [
    ("bajaj", 0.28, 0.35, 0.52, 0.92),
    ("suv", 0.48, 0.32, 0.78, 0.88),
    ("bajaj2", 0.02, 0.40, 0.28, 0.95),
]

reader = PlateReader()
print("engine", reader.engine)
for name, x, y, x2, y2 in guesses:
    crops = plate_crops_for_box(frame, x * w, y * h, x2 * w, y2 * h)
    print(f"{name}: {len(crops)} crops")
    for i, crop in enumerate(crops):
        path = OUT / f"{name}_{i}.jpg"
        cv2.imencode(".jpg", crop)[1].tofile(str(path))
        plate, conf = reader.read_crop(crop)
        print(f"  crop{i} -> {plate!r} conf={conf:.3f} path={path.name}")
