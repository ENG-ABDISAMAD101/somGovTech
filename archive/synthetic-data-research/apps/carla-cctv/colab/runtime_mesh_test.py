"""Runtime mesh test (PLY / GLB) for CARLA 0.9.15 static.prop.mesh, rigidly attached to a vehicle rear.

Usage: MESH_FILE=/content/work/meshtest/plate.ply python runtime_mesh_test.py
Safe: spawns one vehicle, one camera, one mesh prop; destroys all of them at the end. No restart.
Evidence: bounding box of the mesh actor, attachment check, RGB frames WITH and WITHOUT the mesh,
and the count of pixels that changed between them (visible-pixel measure). No ground truth to OCR.
"""
import os, time
from pathlib import Path
import numpy as np
import carla
import cv2

MESH = Path(os.environ.get("MESH_FILE", "/content/work/meshtest/plate.ply"))
OUT = Path("/content/work/meshtest") / MESH.stem
OUT.mkdir(parents=True, exist_ok=True)
W, H, FOV = 1280, 720, 90.0
FPX = W / (2.0 * np.tan(np.radians(FOV / 2.0)))

c = carla.Client("127.0.0.1", 2000)
c.set_timeout(30)
w = c.get_world()
bpl = w.get_blueprint_library()
sps = w.get_map().get_spawn_points()
sp = sps[int(os.environ.get("SP_INDEX", "20"))]
f = sp.get_forward_vector()
yaw = sp.rotation.yaw

vehicle = None
for bp in bpl.filter("vehicle.*"):
    if bp.id == "vehicle.tesla.model3":
        vehicle = w.try_spawn_actor(bp, sp)
        break
if vehicle is None:
    vehicle = w.try_spawn_actor(bpl.filter("vehicle.*")[0], sp)
assert vehicle is not None, "vehicle spawn failed"
vehicle.set_simulate_physics(False)
print("VEHICLE", vehicle.type_id, "id", vehicle.id)
ext = vehicle.bounding_box.extent
print("VEHICLE_EXTENT_M", round(ext.x, 3), round(ext.y, 3), round(ext.z, 3))

# Camera looks at the vehicle REAR (vehicle drives +forward, so rear faces the camera behind it)
cam_bp = bpl.find("sensor.camera.rgb")
cam_bp.set_attribute("image_size_x", str(W))
cam_bp.set_attribute("image_size_y", str(H))
cam_bp.set_attribute("fov", str(FOV))
cam_tf = carla.Transform(
    carla.Location(sp.location.x - f.x * 3.2, sp.location.y - f.y * 3.2, sp.location.z + 1.3),
    carla.Rotation(pitch=0, yaw=yaw, roll=0),
)
cam = w.spawn_actor(cam_bp, cam_tf)
FR = {"f": None}


def on(img):
    a = np.frombuffer(img.raw_data, np.uint8).reshape((img.height, img.width, 4))
    FR["f"] = np.ascontiguousarray(a[:, :, :3].copy())


cam.listen(on)


def grab(n=12):
    FR["f"] = None
    for _ in range(n):
        w.wait_for_tick(seconds=2)
    return FR["f"]


# Baseline frame: vehicle only
base = grab()

# Attach the mesh to the vehicle REAR (local -X is rear), just outside the bumper, plate centre ~0.5 m high
mesh_bp = bpl.find("static.prop.mesh")
mesh_bp.set_attribute("mesh_path", str(MESH))
mesh_bp.set_attribute("scale", os.environ.get("MESH_SCALE", "1.0"))
rel = carla.Transform(
    carla.Location(x=-(ext.x + 0.02), y=0.0, z=0.5),
    carla.Rotation(pitch=0, yaw=180, roll=0),
)
try:
    mesh = w.spawn_actor(mesh_bp, rel, attach_to=vehicle, attachment_type=carla.AttachmentType.Rigid)
    print("MESH_SPAWN_OK id", mesh.id, "parent", mesh.parent.id if mesh.parent else None)
except Exception as exc:  # noqa: BLE001
    print("MESH_SPAWN_FAIL", str(exc)[:300])
    mesh = None

with_mesh = None
if mesh is not None:
    time.sleep(0.5)
    bb = mesh.bounding_box
    print("MESH_BBOX_FULL_M", round(bb.extent.x * 2, 4), round(bb.extent.y * 2, 4), round(bb.extent.z * 2, 4))
    print("MESH_BBOX_IS_FINITE", bool(np.isfinite([bb.extent.x, bb.extent.y, bb.extent.z]).all()))
    print("MESH_WORLD_LOC", round(mesh.get_location().x, 3), round(mesh.get_location().y, 3), round(mesh.get_location().z, 3))
    with_mesh = grab()

# Projection of the rear plate position
M = np.array(cam_tf.get_inverse_matrix())
probe = carla.Location(sp.location.x, sp.location.y, sp.location.z)
if mesh is not None:
    pc = mesh.get_location()
    lp = M @ np.array([pc.x, pc.y, pc.z, 1.0])
    u = W / 2.0 + FPX * lp[1] / lp[0]
    v = H / 2.0 - FPX * lp[2] / lp[0]
    print("PROJ_PX", round(u), round(v), "DIST_M", round(float(lp[0]), 2))

if base is not None and with_mesh is not None:
    cv2.imwrite(str(OUT / "frame_without_mesh.png"), base)
    cv2.imwrite(str(OUT / "frame_with_mesh.png"), with_mesh)
    diff = np.abs(with_mesh.astype(int) - base.astype(int)).sum(axis=2)
    changed = int((diff > 30).sum())
    print("CHANGED_PIXELS", changed, "of", W * H)
    if changed > 0:
        ys, xs = np.where(diff > 30)
        x0, x1, y0, y1 = int(xs.min()), int(xs.max()), int(ys.min()), int(ys.max())
        print("CHANGED_BOX_PX", x0, y0, x1, y1, "size", x1 - x0, y1 - y0)
        cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
        crop = with_mesh[max(0, cy - 100):cy + 100, max(0, cx - 160):cx + 160]
        cv2.imwrite(str(OUT / "crop_with_mesh.png"), cv2.resize(crop, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC))
        print("CROP_SAVED", OUT / "crop_with_mesh.png")
else:
    print("NO_FRAMES")

# Cleanup: destroy everything this script spawned
for a in (mesh, cam, vehicle):
    try:
        if a is not None:
            if hasattr(a, "stop"):
                a.stop()
            a.destroy()
    except Exception as exc:  # noqa: BLE001
        print("CLEANUP_WARN", str(exc)[:120])
print("CLEANED_UP", OUT)
