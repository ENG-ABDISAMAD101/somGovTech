"""Plate-face corner projection check (Phase 1, step 1).

Projects the four rear-face corners of the plate prop, and the four corners of the
4:1 texture band on that face, into a close RGB camera using CARLA world transforms.
Uses no silhouette and no white-threshold ground truth. Saves RGB frames, overlays
and pixel measurements. The result is for projection validation only; it is not OCR input.

Run on the CARLA host with the server already running:
    PLATE_TEX_MODE=letterbox python plate_face_corner_check.py
"""
from __future__ import annotations

import json
import math
import os
import queue
import sys
import time

import numpy as np
import cv2

sys.path.insert(0, os.environ.get("CARLA_CCTV_DIR", "/content/work"))
os.environ.setdefault("PLATE_TEX_MODE", "letterbox")

import carla  # noqa: E402
import plate_camera_eval as pce  # noqa: E402

OUT = os.environ.get("CHECK_OUT", "/content/work/evidence/corner_check_letterbox")
W, H, FOV = 1920, 1080, 40.0
DISTS = [6.0, 8.0, 9.0]
BAND_HALF = 0.25  # letterbox band = rows 192..320 of 512 -> +/-0.25 of half-height


def _rect(points_world: np.ndarray, cam_tf) -> tuple[np.ndarray, np.ndarray]:
    return pce.project(points_world, cam_tf, W, H, FOV)


def main() -> int:
    os.makedirs(OUT, exist_ok=True)
    client = carla.Client("127.0.0.1", 2000)
    client.set_timeout(60)
    world = client.get_world()
    bp = world.get_blueprint_library()
    cars = [b for b in bp.filter("vehicle.*") if b.has_attribute("number_of_wheels")
            and int(b.get_attribute("number_of_wheels")) == 4]
    sp = world.get_map().get_spawn_points()[0]
    veh = world.spawn_actor(cars[0], sp)
    time.sleep(1.0)
    plates = pce.build_plates(world, carla, bp, [veh])
    time.sleep(1.0)
    plate = plates[0]["actor"]
    print("TEX_MODE", pce.MODE, "TEX_APPLIED", plates[0]["applied"], flush=True)

    bb = plate.bounding_box
    ext = np.array([bb.extent.x, bb.extent.y, bb.extent.z])
    loc = np.array([bb.location.x, bb.location.y, bb.location.z])
    A = pce.m44(plate.get_transform())

    def to_world(local_pts):
        return np.array([(A @ np.append(loc + p, 1.0))[:3] for p in local_pts])

    # Rear face = local +x face (prop yaw 180 => local +x points away from the car).
    # Corner order for a polygon: (-y,-z), (-y,+z), (+y,+z), (+y,-z).
    order = [(-1, -1), (-1, 1), (1, 1), (1, -1)]
    face_local = [np.array([ext[0], sy * ext[1], sz * ext[2]]) for sy, sz in order]
    band_local = [np.array([ext[0], sy * ext[1], sz * BAND_HALF * ext[2]]) for sy, sz in order]
    face_w = to_world(face_local)
    band_w = to_world(band_local)
    normal_w = (A @ np.array([1.0, 0.0, 0.0, 0.0]))[:3]
    centre_w = to_world([np.zeros(3)])[0]

    vt = veh.get_transform()
    yaw = math.radians(vt.rotation.yaw)
    fx, fy = math.cos(yaw), math.sin(yaw)
    target_z = vt.location.z + 0.6
    cam_bp = bp.find("sensor.camera.rgb")
    cam_bp.set_attribute("image_size_x", str(W))
    cam_bp.set_attribute("image_size_y", str(H))
    cam_bp.set_attribute("fov", str(FOV))

    records = []
    try:
        for d in DISTS:
            cam_loc = carla.Location(x=vt.location.x - d * fx, y=vt.location.y - d * fy, z=vt.location.z + 0.9)
            pitch = math.degrees(math.atan2(target_z - cam_loc.z, d))
            cam_tf = carla.Transform(cam_loc, carla.Rotation(pitch=pitch, yaw=vt.rotation.yaw, roll=0.0))
            q: queue.Queue = queue.Queue()
            cam = world.spawn_actor(cam_bp, cam_tf)
            cam.listen(q.put)
            img = q.get(timeout=20)
            while not q.empty():
                img = q.get()
            cam.stop()
            cam.destroy()
            bgr = np.frombuffer(img.raw_data, dtype=np.uint8).reshape(H, W, 4)[:, :, :3].copy()

            band_px, band_dep = _rect(band_w, cam_tf)
            face_px, face_dep = _rect(face_w, cam_tf)
            facing = float(np.dot(normal_w - centre_w, np.array([cam_loc.x, cam_loc.y, cam_loc.z]) - centre_w))
            tag = "d%02d" % int(d)
            cv2.imwrite(os.path.join(OUT, "rgb_%s.png" % tag), bgr)
            ov = bgr.copy()
            cv2.polylines(ov, [face_px.astype(np.int32)], True, (0, 255, 0), 3)
            cv2.polylines(ov, [band_px.astype(np.int32)], True, (255, 0, 255), 3)
            for i, p in enumerate(band_px):
                cv2.putText(ov, str(i), (int(p[0]), int(p[1])), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (255, 255, 0), 2)
            cv2.imwrite(os.path.join(OUT, "overlay_%s.png" % tag), ov)
            rec = {
                "dist_m": d,
                "cam_loc": [round(cam_loc.x, 3), round(cam_loc.y, 3), round(cam_loc.z, 3)],
                "cam_pitch_deg": round(pitch, 3),
                "face_corners_px": face_px.round(1).tolist(),
                "band_corners_px": band_px.round(1).tolist(),
                "depths": [round(float(v), 3) for v in band_dep],
                "face_normal_faces_camera": facing > 0,
            }
            records.append(rec)
            print(json.dumps(rec), flush=True)
    finally:
        plate.destroy()
        veh.destroy()
    with open(os.path.join(OUT, "results.json"), "w") as f:
        json.dump(records, f, indent=1)
    print("SAVED", OUT, flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
