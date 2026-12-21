"""
Offline CPU detection on rendered CCTV clips.

  python apps/blender-cctv/scripts/detect.py --camera cam-km4
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WEB_CCTV = ROOT.parent / "web" / "public" / "cctv"
OUT = ROOT / "out"


def iou(a: dict, b: dict) -> float:
    ax2, ay2 = a["x"] + a["w"], a["y"] + a["h"]
    bx2, by2 = b["x"] + b["w"], b["y"] + b["h"]
    ix1, iy1 = max(a["x"], b["x"]), max(a["y"], b["y"])
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    iw, ih = max(0.0, ix2 - ix1), max(0.0, iy2 - iy1)
    inter = iw * ih
    if inter <= 0:
        return 0.0
    union = a["w"] * a["h"] + b["w"] * b["h"] - inter
    return inter / union if union > 0 else 0.0


def tax_from_plate(plate: str) -> str:
    digits = "".join(ch for ch in plate if ch.isdigit())
    last = int(digits[-1]) if digits else 0
    if last % 3 == 0:
        return "GREEN"
    if last % 3 == 1:
        return "RED"
    return "YELLOW"


def normalize_plate(s: str) -> str:
    return "".join(ch for ch in (s or "").upper() if ch.isalnum() or ch == "-")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--camera", default="cam-km4")
    ap.add_argument("--video", default="")
    args = ap.parse_args()

    video = Path(args.video) if args.video else WEB_CCTV / f"{args.camera}.mp4"
    if not video.is_file():
        print(f"FAIL: missing video {video}")
        sys.exit(1)

    try:
        from ultralytics import YOLO
    except ImportError:
        print("FAIL: pip install ultralytics")
        sys.exit(1)

    try:
        import easyocr
        import cv2
    except ImportError as exc:
        print(f"FAIL: need opencv-python-headless easyocr ({exc})")
        sys.exit(1)

    model = YOLO("yolov8n.pt")
    reader = easyocr.Reader(["en"], gpu=False)
    vehicle_cls = {2, 3, 5, 7}  # car, motorcycle, bus, truck

    cap = cv2.VideoCapture(str(video))
    fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))

    frames_out: list[dict] = []
    best_plate: dict[int, tuple[str, float]] = {}
    frame_i = 0

    while True:
        ok, frame = cap.read()
        if not ok:
            break
        results = model.track(
            frame, persist=True, tracker="bytetrack.yaml", verbose=False, classes=list(vehicle_cls)
        )
        dets = []
        if results and results[0].boxes is not None:
            boxes = results[0].boxes
            for i in range(len(boxes)):
                xyxy = boxes.xyxy[i].cpu().numpy()
                conf = float(boxes.conf[i].cpu().numpy())
                tid = int(boxes.id[i].cpu().numpy()) if boxes.id is not None else i
                x1, y1, x2, y2 = map(float, xyxy)
                bw, bh = x2 - x1, y2 - y1
                py1 = int(y1 + bh * 0.55)
                py2 = int(y2)
                px1 = int(x1 + bw * 0.15)
                px2 = int(x2 - bw * 0.15)
                plate_text = ""
                plate_conf = 0.0
                if py2 > py1 and px2 > px1:
                    crop = frame[py1:py2, px1:px2]
                    if crop.size > 0:
                        ocr = reader.readtext(crop)
                        if ocr:
                            best = max(ocr, key=lambda r: r[2])
                            plate_text = normalize_plate(best[1])
                            plate_conf = float(best[2])
                            prev = best_plate.get(tid)
                            if prev is None or plate_conf > prev[1]:
                                best_plate[tid] = (plate_text, plate_conf)
                if tid in best_plate:
                    plate_text = best_plate[tid][0]
                    plate_conf = max(plate_conf, best_plate[tid][1])
                dets.append(
                    {
                        "track_id": tid,
                        "x": x1 / w,
                        "y": y1 / h,
                        "w": bw / w,
                        "h": bh / h,
                        "plate": plate_text,
                        "confidence": conf,
                        "plate_confidence": plate_conf,
                        "tax_status": tax_from_plate(plate_text),
                    }
                )
        frames_out.append({"frame": frame_i + 1, "time_s": frame_i / fps, "detections": dets})
        frame_i += 1
        if frame_i % 25 == 0:
            print(f"detected frame {frame_i}")

    cap.release()

    payload = {
        "camera_id": args.camera,
        "fps": fps,
        "resolution": [w, h],
        "source": "recorded",
        "frames": frames_out,
    }
    WEB_CCTV.mkdir(parents=True, exist_ok=True)
    out_json = WEB_CCTV / f"{args.camera}.json"
    out_json.write_text(json.dumps(payload), encoding="utf-8")
    print(f"Wrote {out_json} ({frame_i} frames)")

    gt_path = OUT / args.camera / "ground_truth.json"
    if not gt_path.is_file():
        print("No ground_truth.json — skip accuracy report")
        return

    gt = json.loads(gt_path.read_text(encoding="utf-8"))
    matched_veh = 0
    total_gt = 0
    plate_ok = 0
    plate_total = 0

    # Match by nearest time_s (render FPS may differ from playback FPS)
    for gf in gt["frames"]:
        t = gf.get("time_s", 0.0)
        best_fr = min(frames_out, key=lambda fr: abs(fr["time_s"] - t))
        gvs = gf.get("vehicles", [])
        dvs = best_fr.get("detections", [])
        used = set()
        for gv in gvs:
            total_gt += 1
            best_i, best_iou = -1, 0.0
            for j, dv in enumerate(dvs):
                if j in used:
                    continue
                score = iou(gv["bbox"], dv)
                if score > best_iou:
                    best_iou, best_i = score, j
            if best_iou >= 0.3 and best_i >= 0:
                matched_veh += 1
                used.add(best_i)
                plate_total += 1
                gt_plate = normalize_plate(gv["plate"])
                pr_plate = normalize_plate(dvs[best_i].get("plate") or "")
                if gt_plate and pr_plate and (gt_plate in pr_plate or pr_plate in gt_plate):
                    plate_ok += 1

    report = {
        "frames": frame_i,
        "vehicle_recall_iou0.3": round(matched_veh / total_gt, 3) if total_gt else None,
        "matched_vehicles": matched_veh,
        "gt_vehicles": total_gt,
        "plate_match_rate": round(plate_ok / plate_total, 3) if plate_total else None,
        "plate_ok": plate_ok,
        "plate_total": plate_total,
    }
    print(json.dumps(report, indent=2))
    (OUT / args.camera / "detect_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
