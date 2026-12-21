"""OCR already-saved plate crops for evidence without re-seeking video."""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "vision-worker"))

import cv2  # noqa: E402

from vision_worker.plates import PlateReader, resolve_ocr_against_registry  # noqa: E402

REG = ["M68801", "M7A937", "AI-5370", "AI5370"]


def load_bgr(path: Path):
    buf = np.frombuffer(path.read_bytes(), dtype=np.uint8)
    return cv2.imdecode(buf, cv2.IMREAD_COLOR)


def main() -> None:
    reader = PlateReader()
    paths = []
    paths += sorted((ROOT / "data/validation-sayidka").glob("track_*_plate.jpg"))
    paths += sorted((ROOT / "data/debug-plates").glob("*plate*.jpg"))
    paths += sorted((ROOT / "data/debug-plates").glob("track_*_c0.jpg"))
    print("engine", reader.engine, "n", len(paths))
    for p in paths:
        img = load_bgr(p)
        if img is None:
            print(p.name, "unreadable")
            continue
        text, conf = reader.read_crop(img, registry=None)
        hit = resolve_ocr_against_registry(text or "", REG) if text else None
        print(f"{p.name}: raw={text!r} conf={conf:.3f} hit={hit}")


if __name__ == "__main__":
    main()
