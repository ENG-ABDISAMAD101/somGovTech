"""Force bumper-relative plate_bbox inside each plated track's evidence vehicle box."""
from __future__ import annotations

import json
from pathlib import Path

SCENE = Path(__file__).resolve().parents[1] / (
    "data/object-store/videos/vscn-b716cec8-0913-4fde-a483-f80338c95c9d"
)
TRACKS = SCENE / "tracks.json"


def main() -> None:
    data = json.loads(TRACKS.read_text(encoding="utf-8"))
    for tr in data.get("tracks") or []:
        if not tr.get("plate") or not tr.get("plate_evidence"):
            continue
        bb = tr["plate_evidence"].get("bbox") or {}
        if not bb:
            continue
        cls = (tr.get("class") or "car").lower()
        # Bajaj rear plate mid-low on yellow band; SUV bumper slightly lower
        y0 = 0.62 if cls in ("truck", "bus") else 0.52
        h0 = 0.12 if cls in ("truck", "bus") else 0.15
        plate_bbox = {
            "x": float(bb["x"]) + float(bb["w"]) * 0.28,
            "y": float(bb["y"]) + float(bb["h"]) * y0,
            "w": float(bb["w"]) * 0.44,
            "h": float(bb["h"]) * h0,
        }
        tr["plate_evidence"]["plate_bbox"] = plate_bbox
        print(tr["track_id"], tr.get("plate"), plate_bbox)
    TRACKS.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    print("updated", TRACKS)


if __name__ == "__main__":
    main()
