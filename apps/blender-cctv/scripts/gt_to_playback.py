"""Optional: resample ground_truth.json to 25fps playback tracks (for debugging overlays).

Does NOT overwrite cam-km4.json from detect.py — writes cam-km4.gt.json only.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "out"
WEB = ROOT.parent / "web" / "public" / "cctv"


def tax_from_plate(plate: str) -> str:
    digits = "".join(ch for ch in plate if ch.isdigit())
    last = int(digits[-1]) if digits else 0
    if last % 3 == 0:
        return "GREEN"
    if last % 3 == 1:
        return "RED"
    return "YELLOW"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--camera", default="cam-km4")
    ap.add_argument("--fps", type=float, default=25.0)
    ap.add_argument("--seconds", type=float, default=10.0)
    args = ap.parse_args()
    gt = json.loads((OUT / args.camera / "ground_truth.json").read_text(encoding="utf-8"))
    frames = []
    n = int(args.seconds * args.fps)
    for i in range(n):
        t = i / args.fps
        best = min(gt["frames"], key=lambda fr: abs(fr["time_s"] - t))
        dets = []
        for v in best.get("vehicles", []):
            bb = v["bbox"]
            dets.append(
                {
                    "track_id": hash(v["id"]) % 10000,
                    "x": bb["x"],
                    "y": bb["y"],
                    "w": bb["w"],
                    "h": bb["h"],
                    "plate": v["plate"],
                    "confidence": 1.0,
                    "tax_status": tax_from_plate(v["plate"]),
                }
            )
        frames.append({"frame": i + 1, "time_s": t, "detections": dets})
    payload = {
        "camera_id": args.camera,
        "fps": args.fps,
        "source": "ground_truth_resampled",
        "frames": frames,
    }
    path = WEB / f"{args.camera}.gt.json"
    path.write_text(json.dumps(payload), encoding="utf-8")
    print("wrote", path)


if __name__ == "__main__":
    main()
