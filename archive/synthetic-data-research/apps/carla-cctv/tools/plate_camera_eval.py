"""Plate readability experiment on live CARLA RGB frames (Colab, CARLA 0.9.15).

For each configuration this script:
  1. captures a baseline frame from the existing traffic CCTV camera
     (1280x720, FOV 90, same placement as phase4_mini.py), and
  2. captures a close-range plate camera (1920x1080, FOV 40) placed behind the
     target vehicle's rear plate mesh,
then runs production localisation + OCR and enhanced OCR variants on the RGB pixels.

Ground-truth text is used ONLY to score results afterwards and is never passed to OCR.
The projected plate box comes from CARLA geometry and is used ONLY as a localisation
reference (IoU). It is never converted to text or fed to OCR as a label.

Outputs go to <WORK>/evidence/cam_exp/ (frames, crops, results.json).
"""

from __future__ import annotations

import json
import math
import os
import shutil
import sys
import time
from pathlib import Path

import cv2
import numpy as np

WORK = Path(os.environ.get("SOMGOV_WORK", "/content/work"))
sys.path.insert(0, str(WORK))

import carla  # noqa: E402
from carla_cctv.anpr_pipeline import PLATE_PATTERN, AnprPipeline, format_mog, normalize_plate  # noqa: E402
from carla_cctv.plates import SIM_PLATES, _np_to_carla_texture, render_plate_rgb  # noqa: E402

# stretch   = plates.py texture (4:1 plate stretched over the square box face)
# letterbox = same plate kept at 4:1 inside a square texture (aspect-preserving)
MODE = os.environ.get("PLATE_TEX_MODE", "letterbox")
OUT = WORK / "evidence" / f"cam_exp_{MODE}"
OUT.mkdir(parents=True, exist_ok=True)

N_VEH = 8
TRAFFIC = {"w": 1280, "h": 720, "fov": 90.0}
CLOSE = {"w": 1920, "h": 1080, "fov": 40.0}
CONFIGS = []
for k in range(12):
    CONFIGS.append({
        "k": k,
        "target": k % N_VEH,
        "dist": [6.0, 7.0, 8.0, 9.0][k % 4],
        "yaw_off": [0.0, -25.0, 25.0][k % 3],
        "height": [0.6, 0.9][k % 2],
    })


def m44(tf):
    return np.array(tf.get_matrix(), dtype=np.float64)


def project(points_world: np.ndarray, cam_tf, W: int, H: int, fov: float):
    """World points (N,3) -> pixel (N,2) and depth. UE camera: x fwd, y right, z up."""
    f = W / (2.0 * math.tan(math.radians(fov) / 2.0))
    inv = np.linalg.inv(m44(cam_tf))
    homo = np.hstack([points_world, np.ones((len(points_world), 1))])
    cam = (inv @ homo.T).T[:, :3]
    x, y, z = cam[:, 0], cam[:, 1], cam[:, 2]
    u = W / 2.0 + f * (y / np.maximum(x, 1e-6))
    v = H / 2.0 - f * (z / np.maximum(x, 1e-6))
    return np.stack([u, v], 1), x


def plate_face_box(plate_actor, cam_tf, W: int, H: int, fov: float):
    """Localisation reference: projected silhouette of the plate mesh (all 8 bounding-box corners).

    Conservative: the mesh is a box, so the silhouette is larger than the textured band.
    Only corners in front of the camera are used; the box is clipped to the frame.
    """
    bb = plate_actor.bounding_box
    ext = np.array([bb.extent.x, bb.extent.y, bb.extent.z])
    loc = np.array([bb.location.x, bb.location.y, bb.location.z])
    A = m44(plate_actor.get_transform())
    corners_local = [loc + np.array([sx * ext[0], sy * ext[1], sz * ext[2]]) for sx in (-1, 1) for sy in (-1, 1) for sz in (-1, 1)]
    world = np.array([(A @ np.append(c, 1.0))[:3] for c in corners_local])
    px, depth = project(world, cam_tf, W, H, fov)
    if np.any(depth <= 0.5):
        return None, "behind_camera"
    x1, y1 = px.min(0)
    x2, y2 = px.max(0)
    # Visible only if the unclipped box overlaps the frame; otherwise there is no reference to score against.
    if x2 < 0 or y2 < 0 or x1 > W - 1 or y1 > H - 1:
        return None, "outside_frame"
    return [int(max(0, x1)), int(max(0, y1)), int(min(W - 1, x2)), int(min(H - 1, y2))], "silhouette"


def iou(a, b):
    if a is None or b is None:
        return 0.0
    ax1, ay1, ax2, ay2 = a
    bx1, by1, bx2, by2 = b
    ix = max(0, min(ax2, bx2) - max(ax1, bx1))
    iy = max(0, min(ay2, by2) - max(ay1, by1))
    inter = ix * iy
    union = (ax2 - ax1) * (ay2 - ay1) + (bx2 - bx1) * (by2 - by1) - inter
    return float(inter / union) if union > 0 else 0.0


def enhance(crop: np.ndarray, target_w: int = 320) -> np.ndarray:
    h, w = crop.shape[:2]
    scale = max(2.0, target_w / max(1, w))
    up = cv2.resize(crop, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
    lab = cv2.cvtColor(up, cv2.COLOR_BGR2LAB)
    l, a, b = cv2.split(lab)
    l = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(4, 4)).apply(l)
    up = cv2.cvtColor(cv2.merge([l, a, b]), cv2.COLOR_LAB2BGR)
    blur = cv2.GaussianBlur(up, (0, 0), 1.2)
    return cv2.addWeighted(up, 1.6, blur, -0.6, 0)


def best_easyocr(reader, img: np.ndarray):
    """Same ranking idea as AnprPipeline._ocr_plate, applied to any image. Returns (text, conf)."""
    if reader is None or img is None or img.size == 0:
        return "", 0.0
    reads = reader.readtext(img)
    cands = []
    for _box, text, score in reads:
        cleaned = format_mog("".join(ch for ch in text.upper() if ch.isalnum() or ch == "-"))
        if len(normalize_plate(cleaned)) < 4:
            continue
        pat = bool(PLATE_PATTERN.match(cleaned.replace(" ", "")))
        cands.append((cleaned, float(score), pat))
    if not cands:
        return "", 0.0
    pool = [c for c in cands if c[2]] or cands
    text, score, _ = max(pool, key=lambda c: c[1])
    return format_mog(text), score


def tesseract_read(img: np.ndarray):
    """Tesseract CLI (free, apt package tesseract-ocr), single text line mode."""
    if shutil.which("tesseract") is None:
        return None
    import subprocess
    import tempfile

    g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) if img.ndim == 3 else img
    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp:
        cv2.imwrite(tmp.name, g)
        proc = subprocess.run(
            ["tesseract", tmp.name, "stdout", "--psm", "7",
             "-c", "tessedit_char_whitelist=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-"],
            capture_output=True, text=True, timeout=60,
        )
    txt = proc.stdout
    return format_mog("".join(ch for ch in txt.upper() if ch.isalnum() or ch == "-"))


def render_for_mode(text: str) -> np.ndarray:
    if MODE == "stretch":
        return render_plate_rgb(text)
    canvas = np.full((512, 512, 3), 120, np.uint8)
    canvas[192:320, :] = render_plate_rgb(text, 512, 128)
    return canvas


def build_plates(w, carla, bp_lib, targets) -> dict:
    """Rear plate mesh per vehicle. Texture is applied by UE object name (the call plates.py uses fails in this build)."""
    prop_bp = bp_lib.find("static.prop.box01")
    out = {}
    for i, v in enumerate(targets[:N_VEH]):
        text = SIM_PLATES[i]
        ext = v.bounding_box.extent
        tf = carla.Transform(
            carla.Location(x=-(ext.x + 0.25), y=0.0, z=max(0.4, ext.z * 0.4)),
            carla.Rotation(pitch=0.0, yaw=180.0, roll=0.0),
        )
        names0 = set(w.get_names_of_all_objects())
        actor = w.spawn_actor(prop_bp, tf, attach_to=v, attachment_type=carla.AttachmentType.Rigid)
        time.sleep(0.3)
        new_names = sorted(set(w.get_names_of_all_objects()) - names0)
        if MODE == "none":
            # Before reference: plain mesh, no texture applied.
            out[i] = {"text": text, "actor": actor, "applied": 0, "names": new_names}
            continue
        tex = _np_to_carla_texture(carla, render_for_mode(text))
        applied = 0
        for nm in new_names:
            try:
                w.apply_color_texture_to_object(nm, carla.MaterialParameter.Diffuse, tex)
                applied += 1
            except Exception as exc:  # noqa: BLE001
                print("TEX_FAIL", text, nm, str(exc)[:80], flush=True)
        out[i] = {"text": text, "actor": actor, "applied": applied, "names": new_names}
    return out


def main() -> int:
    c = carla.Client("127.0.0.1", 2000)
    c.set_timeout(60)
    sv, cv = str(c.get_server_version()), str(c.get_client_version())
    assert "0.9.15" in sv and "0.9.15" in cv, (sv, cv)
    w = c.get_world()
    bp_lib = w.get_blueprint_library()

    # Clean slate: remove vehicles and plate props from earlier runs, then build a fresh scene.
    old = list(w.get_actors().filter("vehicle.*")) + list(w.get_actors().filter("static.prop.box01"))
    for a in old:
        try:
            a.destroy()
        except Exception:  # noqa: BLE001
            pass
    time.sleep(1)

    sps = w.get_map().get_spawn_points()
    cars = [bp for bp in bp_lib.filter("vehicle.*") if int(bp.get_attribute("number_of_wheels").as_int()) >= 4]
    spawned = []
    for i, sp in enumerate(sps[:14]):
        try:
            spawned.append(w.spawn_actor(cars[i % len(cars)], sp))
        except Exception:  # noqa: BLE001
            pass
    sp0 = sps[0]
    f = sp0.get_forward_vector()
    rt = sp0.get_right_vector()
    order = sorted(spawned, key=lambda v: v.get_location().distance(sp0.location))
    targets = order[:N_VEH]
    for i, v in enumerate(targets):
        side = ((i % 3) - 1) * 2.2
        d = 1.0 + i * 0.7
        loc = carla.Location(sp0.location.x + f.x * d + rt.x * side, sp0.location.y + f.y * d + rt.y * side, sp0.location.z + 0.5)
        v.set_transform(carla.Transform(loc, carla.Rotation(pitch=0, yaw=sp0.rotation.yaw + 180, roll=0)))
    for _ in range(10):
        w.wait_for_tick(seconds=2)

    plate_of = build_plates(w, carla, bp_lib, targets)
    for _ in range(10):
        w.wait_for_tick(seconds=2)
    print("PLATES", {i: (v["text"], v["applied"]) for i, v in plate_of.items()}, "MODE", MODE, flush=True)
    plate_of = {i: (v["text"], v["actor"]) for i, v in plate_of.items() if v["applied"] > 0 or MODE == "none"}

    def capture(tf, cam_cfg):
        bp = bp_lib.find("sensor.camera.rgb")
        bp.set_attribute("image_size_x", str(cam_cfg["w"]))
        bp.set_attribute("image_size_y", str(cam_cfg["h"]))
        bp.set_attribute("fov", str(cam_cfg["fov"]))
        holder = {"img": None}

        def cb(img):
            a_ = np.frombuffer(img.raw_data, np.uint8).reshape((img.height, img.width, 4))
            holder["img"] = np.ascontiguousarray(a_[:, :, :3].copy())

        cam = w.spawn_actor(bp, tf)
        cam.listen(cb)
        t0 = time.time()
        frame = None
        while time.time() - t0 < 30:
            w.wait_for_tick(seconds=2)
            if holder["img"] is not None and float(holder["img"].mean()) > 2:
                frame = holder["img"]
                break
        try:
            cam.stop()
            cam.destroy()
        except Exception:  # noqa: BLE001
            pass
        return frame

    # Baseline: traffic camera (same placement as phase4_mini.py)
    base_loc = carla.Location(sp0.location.x - f.x * 6, sp0.location.y - f.y * 6, sp0.location.z + 4.5)
    base_tf = carla.Transform(base_loc, carla.Rotation(pitch=-12, yaw=sp0.rotation.yaw, roll=0))
    base_frame = capture(base_tf, TRAFFIC)
    cv2.imwrite(str(OUT / "original_traffic_cam.png"), base_frame)

    pipe = AnprPipeline(device=0, ocr_gpu=True)
    print("PIPELINE", pipe.status, "plate_model", pipe.plate_model is not None, flush=True)
    tess_ok = shutil.which("tesseract") is not None
    print("TESSERACT", tess_ok, flush=True)

    rows = []
    for cfg in CONFIGS:
        ti = cfg["target"]
        if ti not in plate_of:
            continue
        gt_plate, plate_actor = plate_of[ti]
        gt_norm = normalize_plate(gt_plate)
        ptf = plate_actor.get_transform()
        fwd = ptf.get_forward_vector()
        d = cfg["dist"]
        # Camera stands d metres in front of the plate face, offset sideways by d*tan(angle),
        # raised by height, and aims at the plate centre. The plate stays in frame at every angle.
        rt = ptf.get_right_vector()
        theta = math.radians(cfg["yaw_off"])
        lat = d * math.tan(theta)
        cam_loc = carla.Location(
            ptf.location.x + fwd.x * d + rt.x * lat,
            ptf.location.y + fwd.y * d + rt.y * lat,
            ptf.location.z + cfg["height"],
        )
        vx, vy = ptf.location.x - cam_loc.x, ptf.location.y - cam_loc.y
        vz = ptf.location.z - cam_loc.z
        yaw = math.degrees(math.atan2(vy, vx))
        pitch = math.degrees(math.atan2(vz, math.hypot(vx, vy)))
        cam_rot = carla.Rotation(pitch=pitch, yaw=yaw, roll=0.0)
        close_tf = carla.Transform(cam_loc, cam_rot)
        frame = capture(close_tf, CLOSE)
        if frame is None:
            rows.append({"k": cfg["k"], "error": "no frame"})
            continue
        tag = f"k{cfg['k']:02d}"
        cv2.imwrite(str(OUT / f"original_close_{tag}.png"), frame)

        ref_box, face = plate_face_box(plate_actor, close_tf, CLOSE["w"], CLOSE["h"], CLOSE["fov"])
        if cfg["k"] == 0:
            ctr, dep = project(np.array([[ptf.location.x, ptf.location.y, ptf.location.z]]), close_tf, CLOSE["w"], CLOSE["h"], CLOSE["fov"])
            print("DBG plate", ptf.location, "cam", cam_loc, "cam_rot", cam_rot, "plate_yaw", ptf.rotation.yaw,
                  "centre_px", ctr.tolist(), "depth", dep.tolist(), "ref", ref_box, flush=True)
        results = pipe.process(frame, conf=0.35)
        # Match the detected vehicle that contains the reference plate centre
        chosen = None
        if ref_box is not None:
            cx, cy = (ref_box[0] + ref_box[2]) / 2, (ref_box[1] + ref_box[3]) / 2
            for r in results:
                x1, y1, x2, y2 = r.vehicle_xyxy
                if x1 <= cx <= x2 and y1 <= cy <= y2:
                    chosen = r
                    break

        row = {
            "k": cfg["k"], "tag": tag, "gt_plate_eval_only": gt_plate, "camera": {**CLOSE, "dist_m": d, "height_m": cfg["height"], "yaw_off_deg": cfg["yaw_off"]},
            "ref_box_face": face, "ref_box": ref_box,
            "ref_box_w": (ref_box[2] - ref_box[0]) if ref_box else None,
            "ref_box_h": (ref_box[3] - ref_box[1]) if ref_box else None,
            "vehicles_detected": len(results), "matched_vehicle": chosen is not None,
        }
        if chosen is not None:
            hb = chosen.plate_xyxy
            row["prod_heur_box"] = hb
            row["prod_loc_iou"] = round(iou(hb, ref_box), 3)
            row["prod_status"] = chosen.status
            row["prod_raw"] = chosen.plate_raw
            row["prod_exact"] = chosen.status == "OK" and normalize_plate(chosen.plate_raw) == gt_norm
            if chosen.crop_bgr is not None and chosen.crop_bgr.size:
                cv2.imwrite(str(OUT / f"crop_{tag}_prod_heur.png"), chosen.crop_bgr)
                e_heur = enhance(chosen.crop_bgr)
                cv2.imwrite(str(OUT / f"enh_{tag}_prod_heur.png"), e_heur)
                t_, s_ = best_easyocr(pipe.ocr, e_heur)
                row["enh_heur_easyocr"] = {"text": t_, "score": round(s_, 3), "exact": normalize_plate(t_) == gt_norm}
                if tess_ok:
                    tt = tesseract_read(e_heur)
                    row["enh_heur_tesseract"] = {"text": tt, "exact": normalize_plate(tt or "") == gt_norm}
        if ref_box is not None:
            x1, y1, x2, y2 = ref_box
            ref_crop = frame[y1:y2, x1:x2]
            if ref_crop.size:
                cv2.imwrite(str(OUT / f"crop_{tag}_ref_geom.png"), ref_crop)
                e_ref = enhance(ref_crop)
                cv2.imwrite(str(OUT / f"enh_{tag}_ref_geom.png"), e_ref)
                t_, s_ = best_easyocr(pipe.ocr, e_ref)
                row["diag_geom_crop_easyocr"] = {"text": t_, "score": round(s_, 3), "exact": normalize_plate(t_) == gt_norm}
                if tess_ok:
                    tt = tesseract_read(e_ref)
                    row["diag_geom_crop_tesseract"] = {"text": tt, "exact": normalize_plate(tt or "") == gt_norm}
        rows.append(row)
        print(f"{tag} dist={d} yaw={cfg['yaw_off']} ref={ref_box} prodIoU={row.get('prod_loc_iou')} prod={row.get('prod_status')}:{row.get('prod_raw')!r} gt={gt_norm}", flush=True)

    base_results = pipe.process(base_frame, conf=0.35)
    baseline = [{"status": r.status, "raw": r.plate_raw, "vehicle_w": r.vehicle_xyxy[2] - r.vehicle_xyxy[0],
                 "plate_box": r.plate_xyxy} for r in base_results]

    summary = {
        "server": sv, "client": cv, "pipeline": pipe.status, "tesseract": tess_ok,
        "traffic_camera": TRAFFIC, "close_camera": CLOSE,
        "configs": len(rows),
        "localisation_iou_ge_0_5": sum(1 for r in rows if (r.get("prod_loc_iou") or 0) >= 0.5),
        "prod_exact": sum(1 for r in rows if r.get("prod_exact")),
        "enh_heur_easyocr_exact": sum(1 for r in rows if (r.get("enh_heur_easyocr") or {}).get("exact")),
        "enh_heur_tesseract_exact": sum(1 for r in rows if (r.get("enh_heur_tesseract") or {}).get("exact")),
        "diag_geom_crop_easyocr_exact": sum(1 for r in rows if (r.get("diag_geom_crop_easyocr") or {}).get("exact")),
        "diag_geom_crop_tesseract_exact": sum(1 for r in rows if (r.get("diag_geom_crop_tesseract") or {}).get("exact")),
        "baseline_traffic_frame": baseline,
        "source": "simulated",
    }
    (OUT / "results.json").write_text(json.dumps({"summary": summary, "rows": rows}, indent=1))
    print("SUMMARY", json.dumps({k: v for k, v in summary.items() if k not in ("baseline_traffic_frame",)}), flush=True)
    print("EVAL_DONE", OUT, flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
