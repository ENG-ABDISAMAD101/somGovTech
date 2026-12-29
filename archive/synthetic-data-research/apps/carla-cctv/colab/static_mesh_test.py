"""Runtime test: can CARLA 0.9.15's static.prop.mesh load an OBJ from disk via the mesh_path attribute?

Safe and reversible: writes a small OBJ into /content/work/meshtest, spawns ONE static.prop.mesh in
front of a CCTV-style RGB camera, captures frames, measures the spawned actor's bounding box, saves a
close-up crop, then destroys the prop and the camera. No server restart, no ground truth to OCR.
"""
import os, sys, time
from pathlib import Path
import numpy as np
import carla
import cv2

WORK = Path("/content/work/meshtest")
WORK.mkdir(parents=True, exist_ok=True)

# Plate-sized box, dimensions in metres: 0.29 (x) x 0.004 (y) x 0.12 (z)
hx, hy, hz = 0.145, 0.002, 0.06
verts = [
    (-hx, -hy, -hz), (hx, -hy, -hz), (hx, -hy, hz), (-hx, -hy, hz),
    (-hx, hy, -hz), (hx, hy, -hz), (hx, hy, hz), (-hx, hy, hz),
]
faces = [
    (1, 2, 3), (1, 3, 4),  # -y front
    (5, 7, 6), (5, 8, 7),  # +y back
    (1, 5, 6), (1, 6, 2),  # -z bottom
    (4, 3, 7), (4, 7, 8),  # +z top
    (1, 4, 8), (1, 8, 5),  # -x side
    (2, 6, 7), (2, 7, 3),  # +x side
]
obj_path = WORK / "plate_box.obj"
with open(obj_path, "w") as fh:
    # Richer OBJ: named object, normals, UVs, explicit group. Many loaders reject bare v/f files.
    fh.write("# SOMGOV plate-sized test box (metres)\n")
    fh.write("o SM_SomaliLicensePlate\n")
    for v in verts:
        fh.write("v %.6f %.6f %.6f\n" % v)
    fh.write("vt 0.0 0.0\nvt 1.0 0.0\nvt 1.0 1.0\nvt 0.0 1.0\n")
    fh.write("vn 0.0 -1.0 0.0\nvn 0.0 1.0 0.0\nvn 0.0 0.0 -1.0\nvn 0.0 0.0 1.0\nvn -1.0 0.0 0.0\nvn 1.0 0.0 0.0\n")
    fh.write("g plate\ns off\n")
    normals = [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6]
    for i, f in enumerate(faces):
        n = normals[i]
        fh.write("f %d/%d/%d %d/%d/%d %d/%d/%d\n" % (f[0], 1, n, f[1], 2, n, f[2], 3, n))
print("OBJ_WRITTEN", obj_path, obj_path.stat().st_size, "bytes")

W, H, FOV = 1280, 720, 90.0
FPX = W / (2.0 * np.tan(np.radians(FOV / 2.0)))

c = carla.Client("127.0.0.1", 2000)
c.set_timeout(30)
w = c.get_world()
bpl = w.get_blueprint_library()
sp0 = w.get_map().get_spawn_points()[0]
f = sp0.get_forward_vector()
yaw0 = sp0.rotation.yaw

cam_bp = bpl.find("sensor.camera.rgb")
cam_bp.set_attribute("image_size_x", str(W))
cam_bp.set_attribute("image_size_y", str(H))
cam_bp.set_attribute("fov", str(FOV))
cam_tf = carla.Transform(
    carla.Location(sp0.location.x - f.x * 1.0, sp0.location.y - f.y * 1.0, sp0.location.z + 1.3),
    carla.Rotation(pitch=0, yaw=yaw0, roll=0),
)
cam = w.spawn_actor(cam_bp, cam_tf)
FR = {"f": None}


def on(img):
    a = np.frombuffer(img.raw_data, np.uint8).reshape((img.height, img.width, 4))
    FR["f"] = np.ascontiguousarray(a[:, :, :3].copy())


cam.listen(on)

mesh_bp = bpl.find("static.prop.mesh")
mesh_bp.set_attribute("mesh_path", str(obj_path))
mesh_bp.set_attribute("scale", os.environ.get("MESH_SCALE", "1.0"))

# Place the prop 2 m in front of the camera, facing the camera (plate normal -Y in OBJ -> rotate yaw 90)
loc = carla.Location(sp0.location.x + f.x * 2.0, sp0.location.y + f.y * 2.0, sp0.location.z + 1.3)
rot = carla.Rotation(pitch=0, yaw=yaw0 + 90, roll=0)
try:
    prop = w.spawn_actor(mesh_bp, carla.Transform(loc, rot))
    print("SPAWN_OK actor", prop.id, prop.type_id)
except Exception as exc:  # noqa: BLE001
    print("SPAWN_FAIL", str(exc)[:300])
    cam.stop()
    cam.destroy()
    raise SystemExit(0)

time.sleep(1.0)
for _ in range(15):
    w.wait_for_tick(seconds=2)
bb = prop.bounding_box
print("BBOX_EXTENT_M", round(bb.extent.x * 2, 4), round(bb.extent.y * 2, 4), round(bb.extent.z * 2, 4))
print("ACTOR_LOCATION", round(prop.get_location().x, 3), round(prop.get_location().y, 3), round(prop.get_location().z, 3))

fr = FR["f"]
if fr is not None:
    cv2.imwrite(str(WORK / "static_mesh_full.png"), fr)
    # project prop centre into the camera image (world -> camera local, x fwd, y right, z up)
    M = np.array(cam_tf.get_inverse_matrix())
    pc = prop.get_location()
    lp = M @ np.array([pc.x, pc.y, pc.z, 1.0])
    u = W / 2.0 + FPX * lp[1] / lp[0]
    v = H / 2.0 - FPX * lp[2] / lp[0]
    print("PROJ_PX", round(u), round(v), "DIST_M", round(float(lp[0]), 2))
    uu, vv = int(np.clip(u, 200, W - 200)), int(np.clip(v, 130, H - 130))
    crop = fr[vv - 130:vv + 130, uu - 200:uu + 200]
    cv2.imwrite(str(WORK / "static_mesh_crop.png"), cv2.resize(crop, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC))
    print("FRAME_MEAN", round(float(fr.mean()), 2), "SAVED", WORK / "static_mesh_crop.png")
else:
    print("NO_FRAME")

prop.destroy()
cam.stop()
cam.destroy()
print("CLEANED_UP")
