"""
Offline CPU detection on the FINAL graded/slowed CCTV clip.

  python apps/cctv/scripts/detect.py --camera cam-km4

- YOLO + ByteTrack on every frame
- EMA-smoothed bboxes (alpha~0.35), stable size
- Plate OCR only if crop >= ~80px wide; majority vote per track
- Never invent plate text
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WEB_CCTV = ROOT / "web" / "public" / "cctv"
OUT = Path(__file__).resolve().parents[1] / "out"

VEHICLE_CLS = {2: "car", 3: "motorcycle", 5: "bus", 7: "truck"}
MIN_PLATE_W = 70  # ~80 px target; allow slightly lower after tight yellow-plate crop
EMA_ALPHA = 0.35


def normalize_plate(text: str) -> str:
    return re.sub(r"[^A-Z0-9\-]", "", (text or "").upper())


def fix_uk_digit_confusions(text: str) -> str:
    """OCR often reads 1 as I / 0 as O in the UK AA00AAA year band — still OCR-derived."""
    t = normalize_plate(text)
    m = re.match(r"^([A-Z]{2})([A-Z0-9]{2})([A-Z]{3})$", t)
    if not m:
        return t
    mid = (
        m.group(2)
        .replace("I", "1")
        .replace("O", "0")
        .replace("S", "5")
        .replace("B", "8")
        .replace("Z", "2")
    )
    if not mid.isdigit():
        return t
    return m.group(1) + mid + m.group(3)


def looks_like_plate(text: str) -> bool:
    t = fix_uk_digit_confusions(text)
    if len(t) < 5 or len(t) > 12:
        return False
    digits = sum(c.isdigit() for c in t)
    letters = sum(c.isalpha() for c in t)
    if digits < 2 or letters < 2:
        return False
    # reject garbage OCR / ad fragments
    if re.search(r"(.)\1{3,}", t):
        return False
    if t in {"NONE", "NULL", "TEST", "VIDEO", "CAM", "STAYLOCAL", "APPLYNOW"}:
        return False
    # Prefer structured plate shapes (UK / SO-#### style)
    if re.match(r"^[A-Z]{1,3}\d{1,4}[A-Z]{1,3}$", t):
        return True
    if re.match(r"^[A-Z]{2}\d{4}$", t):  # SO1234-ish
        return True
    if re.match(r"^\d{2,4}[A-Z]{2,4}$", t):
        return True
    return False


def format_plate(text: str) -> str:
    """Keep OCR truth; lightly space UK-style AA00AAA for readability."""
    t = fix_uk_digit_confusions(text)
    m = re.match(r"^([A-Z]{1,3})(\d{1,4})([A-Z]{1,3})$", t)
    if m:
        return f"{m.group(1)}{m.group(2)} {m.group(3)}"
    return t


def plate_roi(frame, x1: float, y1: float, x2: float, y2: float):
    """Crop bumper band; prefer yellow UK plate blob (avoid white chrome/ads)."""
    import cv2
    import numpy as np

    h, w = frame.shape[:2]
    bw, bh = x2 - x1, y2 - y1
    # Lower bumper — below bus ads, around plate height
    py1 = int(max(0, y1 + bh * 0.72))
    py2 = int(min(h, y1 + bh * 0.995))
    px1 = int(max(0, x1 + bw * 0.18))
    px2 = int(min(w, x2 - bw * 0.18))
    crop = frame[py1:py2, px1:px2]
    if crop.size == 0:
        return crop, 0
    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    # Yellow rear plates only (white front plates handled by bumper fallback)
    yellow = cv2.inRange(hsv, (18, 70, 90), (38, 255, 255))
    yellow = cv2.morphologyEx(yellow, cv2.MORPH_CLOSE, np.ones((3, 11), np.uint8))
    cnts, _ = cv2.findContours(yellow, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    best = None
    best_a = 0
    ch, cw = crop.shape[:2]
    for c in cnts:
        x, y, ww, hh = cv2.boundingRect(c)
        area = ww * hh
        ar = ww / max(1, hh)
        if ww < 55 or hh < 14 or ar < 2.2 or ar > 8.0:
            continue
        if area > best_a:
            best_a = area
            best = (x, y, ww, hh)
    if best:
        x, y, ww, hh = best
        pad_x, pad_y = 6, 4
        plate = crop[
            max(0, y - pad_y) : min(ch, y + hh + pad_y),
            max(0, x - pad_x) : min(cw, x + ww + pad_x),
        ]
        if plate.size and plate.shape[1] >= 55:
            return plate, plate.shape[1]
    # Fallback: bottom-most strip of bumper (front white plates / missed yellow)
    strip_h = max(18, int(ch * 0.45))
    strip = crop[max(0, ch - strip_h) : ch, :]
    return strip, strip.shape[1] if strip.size else 0


def simulated_tax(plate: str | None) -> str:
    """Demo mapping — UI must show TAX COLORS SIMULATED. No yellow."""
    if not plate:
        return "BLUE"
    digits = "".join(c for c in plate if c.isdigit())
    last = int(digits[-1]) if digits else -1
    if last < 0:
        return "BLUE"
    return "GREEN" if last % 2 == 0 else "RED"


def ema_box(prev: dict | None, cur: dict, alpha: float = EMA_ALPHA) -> dict:
    if prev is None:
        return dict(cur)
    # Smooth center + keep size more stable (blend size slower)
    cx = prev["x"] + prev["w"] / 2
    cy = prev["y"] + prev["h"] / 2
    ncx = cur["x"] + cur["w"] / 2
    ncy = cur["y"] + cur["h"] / 2
    scx = (1 - alpha) * cx + alpha * ncx
    scy = (1 - alpha) * cy + alpha * ncy
    size_a = alpha * 0.5  # size changes more slowly
    sw = (1 - size_a) * prev["w"] + size_a * cur["w"]
    sh = (1 - size_a) * prev["h"] + size_a * cur["h"]
    return {
        "x": max(0.0, scx - sw / 2),
        "y": max(0.0, scy - sh / 2),
        "w": sw,
        "h": sh,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--camera", default="cam-km4")
    ap.add_argument("--video", default="")
    ap.add_argument("--all", action="store_true")
    args = ap.parse_args()
    cams = ["cam-km4", "cam-km5", "cam-bakara", "cam-maka"] if args.all else [args.camera]
    for cam in cams:
        run_one(cam, args.video if not args.all else "")


def run_one(camera: str, video_arg: str) -> None:
    video = Path(video_arg) if video_arg else WEB_CCTV / f"{camera}.mp4"
    if not video.is_file():
        print(f"SKIP {camera}: missing {video}")
        return

    try:
        from ultralytics import YOLO
        import cv2
        import easyocr
    except ImportError as exc:
        print(f"FAIL: pip install ultralytics opencv-python-headless easyocr ({exc})")
        sys.exit(1)

    print(f"Detecting EVERY frame of {video} …")
    model = YOLO("yolov8n.pt")
    reader = easyocr.Reader(["en"], gpu=False)

    cap = cv2.VideoCapture(str(video))
    fps = float(cap.get(cv2.CAP_PROP_FPS) or 25.0)
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    total_hint = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    if w <= 0 or h <= 0:
        print("FAIL: bad video size")
        return

    # Pass 1: collect raw detections + plate votes
    raw_frames: list[dict] = []
    plate_votes: dict[int, list[str]] = defaultdict(list)
    ema_state: dict[int, dict] = {}
    frame_i = 0
    ocr_attempts = 0

    while True:
        ok, frame = cap.read()
        if not ok:
            break
        results = model.track(
            frame,
            persist=True,
            tracker="bytetrack.yaml",
            verbose=False,
            classes=list(VEHICLE_CLS.keys()),
            conf=0.35,
            imgsz=640,
        )
        dets = []
        if results and results[0].boxes is not None and len(results[0].boxes):
            boxes = results[0].boxes
            for i in range(len(boxes)):
                xyxy = boxes.xyxy[i].cpu().numpy()
                conf = float(boxes.conf[i].cpu().numpy())
                cls_id = int(boxes.cls[i].cpu().numpy())
                tid = int(boxes.id[i].cpu().numpy()) if boxes.id is not None else (900000 + i)
                x1, y1, x2, y2 = map(float, xyxy)
                x1, y1 = max(0.0, x1), max(0.0, y1)
                x2, y2 = min(float(w), x2), min(float(h), y2)
                bw, bh = max(1.0, x2 - x1), max(1.0, y2 - y1)
                box = {"x": x1 / w, "y": y1 / h, "w": bw / w, "h": bh / h}
                box = ema_box(ema_state.get(tid), box)
                ema_state[tid] = box

                # OCR every 8th frame when plate ROI is wide enough (YOLO still every frame)
                if frame_i % 8 == 0:
                    crop, crop_w = plate_roi(frame, x1, y1, x2, y2)
                    if crop_w >= MIN_PLATE_W and crop.size > 0:
                        ocr_attempts += 1
                        up = cv2.resize(crop, None, fx=2.8, fy=2.8, interpolation=cv2.INTER_CUBIC)
                        gray = cv2.cvtColor(up, cv2.COLOR_BGR2GRAY)
                        gray = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(gray)
                        best_cand = None
                        best_conf = 0.0
                        try:
                            ocr = reader.readtext(
                                gray,
                                allowlist="ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
                                paragraph=False,
                            )
                        except Exception:  # noqa: BLE001
                            ocr = []
                        if ocr:
                            parts = sorted(ocr, key=lambda r: float(r[0][0][0]))
                            joined = normalize_plate("".join(p[1] for p in parts))
                            joined_conf = float(sum(float(p[2]) for p in parts) / max(1, len(parts)))
                            candidates = [(joined, joined_conf)]
                            for _bbox, text, conf in parts:
                                candidates.append((normalize_plate(text), float(conf)))
                            for cand, conf in candidates:
                                if looks_like_plate(cand) and conf >= 0.25:
                                    if best_cand is None or len(cand) > len(best_cand) or (
                                        len(cand) == len(best_cand) and conf > best_conf
                                    ):
                                        best_cand, best_conf = cand, conf
                        if best_cand:
                            plate_votes[tid].append(best_cand)

                dets.append(
                    {
                        "track_id": tid,
                        "x": box["x"],
                        "y": box["y"],
                        "w": box["w"],
                        "h": box["h"],
                        "class": VEHICLE_CLS.get(cls_id, "vehicle"),
                        "confidence": round(conf, 4),
                    }
                )

        raw_frames.append({"frame": frame_i + 1, "time_s": round(frame_i / fps, 4), "detections": dets})
        frame_i += 1
        if frame_i % 50 == 0:
            print(f"  frame {frame_i}/{total_hint or '?'}")

    cap.release()

    # Majority vote plates (prefer longer structured reads on ties)
    best_plate: dict[int, str] = {}
    for tid, votes in plate_votes.items():
        if not votes:
            continue
        counted = Counter(votes).most_common()
        top_count = counted[0][1]
        candidates = [p for p, c in counted if c == top_count and looks_like_plate(p)]
        if not candidates:
            continue
        plate = max(candidates, key=len)
        best_plate[tid] = format_plate(plate)

    # Pass 2: attach plates + tax
    frames_out = []
    for fr in raw_frames:
        dets = []
        for d in fr["detections"]:
            tid = d["track_id"]
            plate = best_plate.get(tid)
            tax = simulated_tax(plate)
            dets.append(
                {
                    "track_id": tid,
                    "x": d["x"],
                    "y": d["y"],
                    "w": d["w"],
                    "h": d["h"],
                    "class": d["class"],
                    "confidence": d["confidence"],
                    "plate": plate,  # null if unread — never invented
                    "tax_status": tax,  # GREEN | RED | BLUE
                }
            )
        frames_out.append({"frame": fr["frame"], "time_s": fr["time_s"], "detections": dets})

    tracks_total = len(ema_state)
    tracks_with_plate = len(best_plate)
    rate = round(tracks_with_plate / tracks_total, 3) if tracks_total else 0.0

    payload = {
        "camera_id": camera,
        "fps": fps,
        "resolution": [w, h],
        "duration_s": round(frame_i / fps, 2) if fps else None,
        "source": "recorded_real",
        "tax_status_note": "SIMULATED — green/red from demo plate mapping; blue = unread/unknown. Not live SOMGOV DB.",
        "ema_alpha": EMA_ALPHA,
        "min_plate_crop_px": MIN_PLATE_W,
        "frames": frames_out,
        "stats": {
            "frames": frame_i,
            "tracks_total": tracks_total,
            "tracks_with_plate": tracks_with_plate,
            "plate_success_rate": rate,
            "ocr_attempts": ocr_attempts,
            "plates": best_plate,
        },
    }

    WEB_CCTV.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(parents=True, exist_ok=True)
    out_json = WEB_CCTV / f"{camera}.json"
    out_json.write_text(json.dumps(payload), encoding="utf-8")
    (OUT / f"{camera}_detect_report.json").write_text(json.dumps(payload["stats"], indent=2), encoding="utf-8")
    print(f"Wrote {out_json}")
    print(json.dumps(payload["stats"], indent=2))


if __name__ == "__main__":
    main()
