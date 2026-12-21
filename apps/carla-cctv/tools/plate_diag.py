"""Diagnose RGB plate readability on one saved CARLA frame.

Runs the production AnprPipeline on the frame and writes evidence:
  frame_original.png            the unmodified RGB frame
  frame_annotated.png           pipeline boxes and labels drawn on it
  crop_<i>_vehicle.png          vehicle crop as the pipeline saw it
  crop_<i>_plate.png            plate crop passed to OCR
  diag.json                     boxes, pixel sizes, blur, luma, OCR status

Only RGB pixels go into OCR. Nothing here reads CARLA ground truth.

Usage (on Colab, from /content/work):
  python plate_diag.py <frame.png> <out_dir>
"""

from __future__ import annotations

import json
import os
import sys

import cv2

sys.path.insert(0, os.environ.get("SOMGOV_WORK", "/content/work"))
from carla_cctv.anpr_pipeline import AnprPipeline, annotate_frame  # noqa: E402


def measure(crop) -> dict:
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    p5, p95 = (int(v) for v in __import__("numpy").percentile(gray, [5, 95]))
    return {
        "w": int(crop.shape[1]),
        "h": int(crop.shape[0]),
        "lap_var": round(float(cv2.Laplacian(gray, cv2.CV_64F).var()), 2),
        "mean_luma": round(float(gray.mean()), 1),
        "p5_luma": p5,
        "p95_luma": p95,
    }


def main() -> int:
    frame_path, out_dir = sys.argv[1], sys.argv[2]
    os.makedirs(out_dir, exist_ok=True)
    bgr = cv2.imread(frame_path)
    if bgr is None:
        print("READ_FAIL", frame_path)
        return 2
    h, w = bgr.shape[:2]
    print(f"FRAME {w}x{h} {frame_path}")

    pipe = AnprPipeline(device=0, ocr_gpu=True)
    print("PIPELINE", pipe.status, "plate_model", pipe.plate_model is not None)
    results = pipe.process(bgr, conf=0.35)

    cv2.imwrite(os.path.join(out_dir, "frame_original.png"), bgr)
    cv2.imwrite(os.path.join(out_dir, "frame_annotated.png"), annotate_frame(bgr, results))

    rows = []
    for i, r in enumerate(results):
        x1, y1, x2, y2 = r.vehicle_xyxy
        row = {
            "index": i,
            "vehicle_class": r.vehicle_class,
            "vehicle_conf": r.vehicle_confidence,
            "vehicle_box": [x1, y1, x2, y2],
            "vehicle_w": x2 - x1,
            "vehicle_h": y2 - y1,
            "plate_box": r.plate_xyxy,
            "plate_det_conf": r.plate_confidence,
            "plate_source": "plate_model" if r.plate_confidence > 0.5 and r.plate_xyxy and pipe.plate_model else "heuristic",
            "ocr_status": r.status,
            "ocr_raw": r.plate_raw,
            "ocr_conf": r.ocr_confidence,
            "latencies_ms": r.latencies_ms,
        }
        if r.plate_xyxy:
            px1, py1, px2, py2 = r.plate_xyxy
            row["plate_box_w"] = px2 - px1
            row["plate_box_h"] = py2 - py1
        cv2.imwrite(os.path.join(out_dir, f"crop_{i}_vehicle.png"), bgr[y1:y2, x1:x2])
        if r.crop_bgr is not None and r.crop_bgr.size:
            cv2.imwrite(os.path.join(out_dir, f"crop_{i}_plate.png"), r.crop_bgr)
            row["plate_crop"] = measure(r.crop_bgr)
        rows.append(row)
        print(
            f"V{i} {r.vehicle_class} conf={r.vehicle_confidence:.2f} vehicle={x2 - x1}x{y2 - y1}px "
            f"plate_box={row.get('plate_box_w')}x{row.get('plate_box_h')}px "
            f"crop={row.get('plate_crop', {}).get('w')}x{row.get('plate_crop', {}).get('h')} "
            f"lap={row.get('plate_crop', {}).get('lap_var')} "
            f"ocr={r.status} raw={r.plate_raw!r} conf={r.ocr_confidence:.2f}"
        )

    with open(os.path.join(out_dir, "diag.json"), "w", encoding="utf-8") as fh:
        json.dump({"frame": frame_path, "size": [w, h], "pipeline": pipe.status, "vehicles": rows}, fh, indent=1)
    print("DIAG_WRITTEN", out_dir, "vehicles", len(rows))
    return 0


if __name__ == "__main__":
    sys.exit(main())
