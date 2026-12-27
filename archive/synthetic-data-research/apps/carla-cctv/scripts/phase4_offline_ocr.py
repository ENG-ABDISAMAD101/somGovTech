"""Phase 4 offline acceptance — OCR Somali-style plates from RGB only.

Feed mode: simulated (Pillow-rendered textures; no live CARLA).
Ground-truth plate text is used ONLY for post-OCR evaluation scoring.
OCR never receives the assigned plate string as input.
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

from carla_cctv.anpr_pipeline import AnprPipeline, format_mog, normalize_plate  # noqa: E402
from carla_cctv.plates import SIM_PLATES, render_plate_rgb, save_plate_png  # noqa: E402

OUT = ROOT / "out" / "phase4_offline"
EVIDENCE = OUT / "evidence"


def _bgr_from_rgb(rgb: np.ndarray) -> np.ndarray:
    return cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    EVIDENCE.mkdir(parents=True, exist_ok=True)

    # CPU OCR for local offline; live T4 uses GPU.
    pipe = AnprPipeline(device="cpu", ocr_gpu=False)
    if pipe.ocr is None:
        report = {
            "phase": 4,
            "mode": "simulated",
            "passed": False,
            "error": f"OCR unavailable: {pipe.status}",
            "note": "Install easyocr in carla-cctv venv. Live CARLA verify still deferred.",
        }
        (OUT / "phase4_offline_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(json.dumps(report, indent=2))
        return 1

    rows = []
    t_all = time.time()
    for plate in SIM_PLATES:
        rgb = render_plate_rgb(plate)
        save_plate_png(plate, EVIDENCE / f"{plate}.png")
        bgr = _bgr_from_rgb(rgb)
        # Mild noise only — keep digits readable; still never pass GT into OCR.
        noisy = bgr.copy()
        noisy = noisy.astype(np.float32)
        noisy += np.random.default_rng(abs(hash(plate)) % 10_000).normal(0, 2.5, noisy.shape)
        noisy = np.clip(noisy, 0, 255).astype(np.uint8)

        t0 = time.time()
        # Call OCR path only — no GT string passed in.
        raw, conf, status = pipe._ocr_plate(noisy)
        ocr_ms = (time.time() - t0) * 1000.0
        pred = format_mog(raw) if status == "OK" else raw
        match = normalize_plate(pred) == normalize_plate(plate) if status == "OK" else False
        crop_path = EVIDENCE / f"{plate}_ocr_input.jpg"
        cv2.imwrite(str(crop_path), noisy)
        rows.append(
            {
                "gt_plate": plate,  # evaluation only
                "ocr_raw": raw,
                "ocr_pred": pred,
                "ocr_status": status,
                "ocr_confidence": round(float(conf), 4),
                "match": match,
                "ocr_ms": round(ocr_ms, 2),
                "evidence": str(crop_path.name),
            }
        )
        print(f"{plate} -> {pred} ({status} conf={conf:.2f} match={match} {ocr_ms:.0f}ms)")

    ok = sum(1 for r in rows if r["match"])
    total = len(rows)
    elapsed = (time.time() - t_all) * 1000.0
    # Soft gate: >= 12/15 exact matches on clean simulated textures
    passed = ok >= 12
    report = {
        "phase": 4,
        "mode": "simulated",
        "pipeline_status": pipe.status,
        "plates_total": total,
        "exact_matches": ok,
        "accuracy": round(ok / total, 4) if total else 0.0,
        "passed": passed,
        "acceptance": ">=12/15 exact OCR matches on rendered textures; GT never fed to OCR",
        "total_ms": round(elapsed, 2),
        "avg_ocr_ms": round(sum(r["ocr_ms"] for r in rows) / max(1, total), 2),
        "rows": rows,
        "live_carla": "deferred — restore Kaggle per kaggle/RESTART.md",
    }
    path = OUT / "phase4_offline_report.json"
    path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({k: report[k] for k in ("phase", "mode", "exact_matches", "plates_total", "passed", "avg_ocr_ms")}, indent=2))
    print("WROTE", path)
    return 0 if passed else 2


if __name__ == "__main__":
    raise SystemExit(main())
