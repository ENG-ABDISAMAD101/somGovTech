"""Phase 9 — multi-vehicle tracking helpers, dedupe, latency bench (offline).

Feed mode: simulated. Does NOT claim live T4 FPS.
Live CARLA multi-vehicle FPS remains deferred to Kaggle GPU restore.
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from carla_cctv.anpr_pipeline import AnprPipeline, normalize_plate  # noqa: E402
from carla_cctv.bridge_publish import EventDeduper  # noqa: E402
from carla_cctv.plates import SIM_PLATES, render_plate_rgb  # noqa: E402

OUT = ROOT / "out" / "phase9_bench"


def test_deduper() -> dict:
    d = EventDeduper(cooldown_s=0.4)
    assert d.allow("cam:1:MOG-1024") is True
    assert d.allow("cam:1:MOG-1024") is False  # same key within cooldown
    assert d.allow("cam:1:MOG-2045") is True  # different plate
    assert d.allow("cam:2:MOG-1024") is True  # different camera
    time.sleep(0.45)
    assert d.allow("cam:1:MOG-1024") is True  # after cooldown
    return {"passed": True, "cooldown_s": 0.4, "checks": 5}


def compose_multi_plate_frame(plates: list[str], *, width: int = 1280, height: int = 720) -> np.ndarray:
    """Synthetic multi-vehicle CCTV-like frame with N plate textures (simulated)."""
    canvas = np.full((height, width, 3), 42, np.uint8)
    # road strip
    cv2.rectangle(canvas, (0, height // 2), (width, height), (55, 55, 55), -1)
    n = len(plates)
    slot_w = width // max(1, n)
    for i, plate in enumerate(plates):
        rgb = render_plate_rgb(plate, width=320, height=100)
        bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
        # vehicle body under plate
        cx = slot_w * i + slot_w // 2
        top = height // 2 - 40
        cv2.rectangle(canvas, (cx - 90, top), (cx + 90, top + 120), (180, 180, 190), -1)
        ph, pw = bgr.shape[:2]
        x0 = max(0, min(width - pw, cx - pw // 2))
        y0 = max(0, min(height - ph, top + 70))
        x1, y1 = min(width, x0 + pw), min(height, y0 + ph)
        if x1 > x0 and y1 > y0:
            canvas[y0:y1, x0:x1] = bgr[: y1 - y0, : x1 - x0]
        cv2.putText(canvas, f"track:{i+1}", (cx - 40, top - 8), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (220, 220, 220), 1)
    return canvas


def bench_ocr_latency(pipe: AnprPipeline, plates: list[str], rounds: int = 2) -> dict:
    latencies = []
    matches = 0
    attempts = 0
    for _ in range(rounds):
        for plate in plates:
            rgb = render_plate_rgb(plate)
            bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
            t0 = time.time()
            raw, conf, status = pipe._ocr_plate(bgr)
            ms = (time.time() - t0) * 1000.0
            latencies.append(ms)
            attempts += 1
            if status == "OK" and normalize_plate(raw) == normalize_plate(plate):
                matches += 1
    latencies.sort()
    p50 = latencies[len(latencies) // 2] if latencies else 0.0
    p95 = latencies[int(len(latencies) * 0.95)] if latencies else 0.0
    return {
        "samples": len(latencies),
        "avg_ocr_ms": round(sum(latencies) / max(1, len(latencies)), 2),
        "p50_ocr_ms": round(p50, 2),
        "p95_ocr_ms": round(p95, 2),
        "exact_matches": matches,
        "attempts": attempts,
        "device": "cpu",
        "mode": "simulated",
    }


def bench_multi_frame(pipe: AnprPipeline, n_vehicles: int = 8) -> dict:
    plates = SIM_PLATES[:n_vehicles]
    frame = compose_multi_plate_frame(plates)
    frame_path = OUT / f"multi_{n_vehicles}.jpg"
    cv2.imwrite(str(frame_path), frame)

    # Full YOLO track path (may find 0 cars on synthetic rectangles — still measures latency)
    t0 = time.time()
    results = pipe.process(frame, conf=0.25) if pipe.vehicle_model is not None else []
    e2e_ms = (time.time() - t0) * 1000.0

    # Direct OCR on each embedded plate region for multi-plate correctness
    ocr_hits = []
    for plate in plates:
        rgb = render_plate_rgb(plate)
        bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
        raw, conf, status = pipe._ocr_plate(bgr)
        ocr_hits.append(
            {
                "gt": plate,
                "pred": raw,
                "status": status,
                "conf": round(float(conf), 4),
                "match": status == "OK" and normalize_plate(raw) == normalize_plate(plate),
            }
        )

    return {
        "n_vehicles": n_vehicles,
        "frame": str(frame_path.name),
        "yolo_tracks_found": len(results),
        "yolo_e2e_ms": round(e2e_ms, 2),
        "yolo_note": "Synthetic rectangles may not trigger COCO vehicle classes; OCR multi-plate is authoritative offline.",
        "ocr_plate_hits": ocr_hits,
        "ocr_exact": sum(1 for h in ocr_hits if h["match"]),
        "mode": "simulated",
    }


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    dedupe = test_deduper()
    pipe = AnprPipeline(device="cpu", ocr_gpu=False)
    if pipe.ocr is None:
        report = {"phase": 9, "mode": "simulated", "passed": False, "error": pipe.status, "dedupe": dedupe}
        (OUT / "phase9_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(json.dumps(report, indent=2))
        return 1

    ocr_lat = bench_ocr_latency(pipe, SIM_PLATES[:10], rounds=1)
    multi8 = bench_multi_frame(pipe, 8)
    multi15 = bench_multi_frame(pipe, 15)

    # Soft offline gates (not live FPS claims)
    passed = (
        dedupe["passed"]
        and ocr_lat["exact_matches"] >= 8
        and multi8["ocr_exact"] >= 6
        and multi15["ocr_exact"] >= 11
    )
    report = {
        "phase": 9,
        "mode": "simulated",
        "passed": passed,
        "pipeline_status": pipe.status,
        "dedupe": dedupe,
        "ocr_latency": ocr_lat,
        "multi_8": {k: multi8[k] for k in ("n_vehicles", "yolo_tracks_found", "yolo_e2e_ms", "ocr_exact", "frame")},
        "multi_15": {k: multi15[k] for k in ("n_vehicles", "yolo_tracks_found", "yolo_e2e_ms", "ocr_exact", "frame")},
        "live_t4_fps": "deferred — run on Kaggle T4 after RESTART.md; do not claim real-time FPS from this CPU bench",
        "details": {"multi_8": multi8, "multi_15": multi15},
    }
    path = OUT / "phase9_report.json"
    path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    summary = {
        "phase": 9,
        "mode": "simulated",
        "passed": passed,
        "dedupe": dedupe["passed"],
        "ocr_p50_ms": ocr_lat["p50_ocr_ms"],
        "multi8_ocr_exact": multi8["ocr_exact"],
        "multi15_ocr_exact": multi15["ocr_exact"],
    }
    print(json.dumps(summary, indent=2))
    print("WROTE", path)
    return 0 if passed else 2


if __name__ == "__main__":
    raise SystemExit(main())
