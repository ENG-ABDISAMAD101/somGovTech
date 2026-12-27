"""Orientation test for the plate prop (static.prop.creasedbox03). For each candidate rotation it
spawns the prop in front of a CCTV-style RGB camera, applies the plate texture through the object
name CARLA reports for the new actor, captures a frame, projects the prop centre into the image and
saves a zoomed crop. No ground truth is passed to any detector or OCR; this checks only that the
plate face is visible and upright in the RGB image."""
import os, sys, time
from pathlib import Path
import numpy as np
import carla
import cv2

WORK = Path(os.environ.get("SOMGOV_WORK", "/content/work"))
sys.path.insert(0, str(WORK))
from carla_cctv.plates import render_plate_rgb, _np_to_carla_texture  # noqa: E402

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
CLOSE = os.environ.get("PLATE_CLOSE", "1") == "1"
if CLOSE:  # close-up: camera 3 m in front of the prop, level, plate face visible
    cam_tf = carla.Transform(
        carla.Location(sp0.location.x - f.x * 1.0, sp0.location.y - f.y * 1.0, sp0.location.z + 1.3),
        carla.Rotation(pitch=0, yaw=yaw0, roll=0),
    )
else:
    cam_tf = carla.Transform(
        carla.Location(sp0.location.x - f.x * 6, sp0.location.y - f.y * 6, sp0.location.z + 4.5),
        carla.Rotation(pitch=-12, yaw=yaw0, roll=0),
    )
cam = w.spawn_actor(cam_bp, cam_tf)
FR = {"f": None}


def on(img):
    a = np.frombuffer(img.raw_data, np.uint8).reshape((img.height, img.width, 4))
    FR["f"] = np.ascontiguousarray(a[:, :, :3].copy())


cam.listen(on)

prop_bp = bpl.find("static.prop.creasedbox03")
VARIANTS = {
    "A_roll90": carla.Rotation(pitch=0, yaw=yaw0, roll=90),
    "B_pitch90": carla.Rotation(pitch=90, yaw=yaw0, roll=0),
    "C_roll90_yaw90": carla.Rotation(pitch=0, yaw=yaw0 + 90, roll=90),
    "D_pitch90_yaw90": carla.Rotation(pitch=90, yaw=yaw0 + 90, roll=0),
}
rgb = render_plate_rgb("MOG-1024", width=468, height=200)
if os.environ.get("PLATE_RED") == "1":  # diagnostic: solid red proves whether the texture reaches the mesh
    rgb = np.zeros((200, 468, 3), dtype=np.uint8)
    rgb[:, :, 0] = 255
crops = []
for name, rot in VARIANTS.items():
    d_prop = 2.0 if CLOSE else 6.0
    loc = carla.Location(sp0.location.x + f.x * d_prop, sp0.location.y + f.y * d_prop, sp0.location.z + 0.6)
    names0 = set(w.get_names_of_all_objects())
    prop = w.spawn_actor(prop_bp, carla.Transform(loc, rot))
    time.sleep(0.5)
    new_names = sorted(set(w.get_names_of_all_objects()) - names0)
    tex = _np_to_carla_texture(carla, rgb)
    applied = 0
    for nm in new_names:
        try:
            w.apply_color_texture_to_object(nm, carla.MaterialParameter.Diffuse, tex)
            applied += 1
        except Exception as exc:  # noqa: BLE001
            print("TEX_FAIL", name, nm, str(exc)[:100])
    FR["f"] = None
    for _ in range(12):
        w.wait_for_tick(seconds=2)
    fr = FR["f"]
    # project prop centre into the camera image
    pc = prop.get_transform().location
    M = np.array(cam_tf.get_inverse_matrix())  # world -> camera-local (x fwd, y right, z up)
    lp = M @ np.array([pc.x, pc.y, pc.z, 1.0])
    lx, ly, lz = float(lp[0]), float(lp[1]), float(lp[2])
    u = W / 2.0 + FPX * ly / lx
    v = H / 2.0 - FPX * lz / lx
    print("VARIANT", name, "textures_applied", applied, "proj_px", round(u), round(v), "dist_m", round(lx, 2))
    if fr is not None:
        uu, vv = int(np.clip(u, 200, W - 200)), int(np.clip(v, 130, H - 130))
        crop = fr[vv - 130:vv + 130, uu - 200:uu + 200]
        crop = cv2.resize(crop, None, fx=1.5, fy=1.5, interpolation=cv2.INTER_CUBIC)
        cv2.putText(crop, name, (10, 40), cv2.FONT_HERSHEY_SIMPLEX, 1.1, (0, 0, 255), 3)
        crops.append(crop)
        cv2.imwrite(str(WORK / f"plate_orient_{name}_full.png"), fr)
    prop.destroy()

if crops:
    h = min(c_.shape[0] for c_ in crops)
    crops = [c_[:h] for c_ in crops]
    grid = np.vstack([np.hstack(crops[:2]), np.hstack(crops[2:4])]) if len(crops) == 4 else np.hstack(crops)
    cv2.imwrite(str(WORK / "plate_orient_crops.png"), grid)
    print("ORIENT_CROPS", WORK / "plate_orient_crops.png")
cam.stop()
cam.destroy()
