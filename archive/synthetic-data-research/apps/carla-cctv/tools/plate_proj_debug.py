"""Debug the plate-box projection on the live CARLA world (no capture, no OCR).

Prints, for the first plate prop found: bounding-box location/extent (local),
actor world transform, and the 8 corners in pixels for a camera placed 6 m in
front of the plate. Used to find the projection bug in plate_face_box().
"""
import math
import sys
import os
from pathlib import Path

import numpy as np

WORK = Path(os.environ.get("SOMGOV_WORK", "/content/work"))
sys.path.insert(0, str(WORK))
import carla  # noqa: E402
from plate_camera_eval import m44, project  # noqa: E402

c = carla.Client("127.0.0.1", 2000)
c.set_timeout(30)
w = c.get_world()
props = list(w.get_actors().filter("static.prop.box01"))
print("BOX01_ACTORS", len(props), flush=True)
if not props:
    raise SystemExit("no plate props in world")
p = props[0]
bb = p.bounding_box
tf = p.get_transform()
print("BB_LOC", bb.location.x, bb.location.y, bb.location.z, "EXT", bb.extent.x, bb.extent.y, bb.extent.z, flush=True)
print("ACTOR_LOC", tf.location.x, tf.location.y, tf.location.z, "YAW", tf.rotation.yaw, flush=True)
fwd = tf.get_forward_vector()
cam_loc = carla.Location(tf.location.x + fwd.x * 6.0, tf.location.y + fwd.y * 6.0, tf.location.z + 0.6)
cam_tf = carla.Transform(cam_loc, carla.Rotation(pitch=-5.7, yaw=tf.rotation.yaw + 180.0, roll=0.0))
W, H, FOV = 1920, 1080, 40.0
ext = np.array([bb.extent.x, bb.extent.y, bb.extent.z])
loc = np.array([bb.location.x, bb.location.y, bb.location.z])
A = m44(tf)
corners = []
for sx in (-1, 1):
    for sy in (-1, 1):
        for sz in (-1, 1):
            corners.append(loc + np.array([sx * ext[0], sy * ext[1], sz * ext[2]]))
world = np.array([(A @ np.append(cc, 1.0))[:3] for cc in corners])
px, depth = project(world, cam_tf, W, H, FOV)
print("CORNER_WORLD", np.round(world, 3).tolist(), flush=True)
print("CORNER_PX", np.round(px, 1).tolist(), flush=True)
print("CORNER_DEPTH", np.round(depth, 3).tolist(), flush=True)
ctr, dep = project(np.array([[tf.location.x, tf.location.y, tf.location.z]]), cam_tf, W, H, FOV)
print("CENTRE_PX", np.round(ctr, 1).tolist(), "DEPTH", np.round(dep, 3).tolist(), flush=True)
