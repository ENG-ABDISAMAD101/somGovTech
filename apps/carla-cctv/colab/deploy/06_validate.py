# Verify CARLA client/server 0.9.15, load Town10HD_Opt, spawn 15 vehicles, save one RGB frame.
import carla, numpy as np, time, json
from PIL import Image
c = carla.Client("127.0.0.1", 2000); c.set_timeout(60)
sv, cv = c.get_server_version(), c.get_client_version()
print("SERVER", sv, "CLIENT", cv)
assert "0.9.15" in sv and "0.9.15" in cv
w = c.load_world("Town10HD_Opt"); print("MAP", w.get_map().name)
bp_lib = w.get_blueprint_library()
sps = w.get_map().get_spawn_points()
cars = [b for b in bp_lib.filter("vehicle.*") if int(b.get_attribute("number_of_wheels").as_int()) >= 4]
spawned = []
for i, sp in enumerate(sps[:40]):
    a = w.try_spawn_actor(cars[i % len(cars)], sp)
    if a: spawned.append(a)
    if len(spawned) == 15: break
tm = c.get_trafficmanager(8000)
for v in spawned: v.set_autopilot(True, tm.get_port())
print("VEHICLES", len(spawned))
bp = bp_lib.find("sensor.camera.rgb"); bp.set_attribute("image_size_x", "1280"); bp.set_attribute("image_size_y", "720")
sp0 = sps[0]
cam = w.spawn_actor(bp, carla.Transform(carla.Location(sp0.location.x-12, sp0.location.y, sp0.location.z+5.5), carla.Rotation(pitch=-18, yaw=sp0.rotation.yaw)))
got = {}
def on(img):
    if "f" not in got:
        a = np.frombuffer(img.raw_data, np.uint8).reshape((img.height, img.width, 4))
        got["f"] = a[:, :, :3][:, :, ::-1].copy()
cam.listen(on)
t0 = time.time()
while "f" not in got and time.time() - t0 < 60: time.sleep(0.1)
cam.stop(); cam.destroy()
assert "f" in got, "no camera frame"
Image.fromarray(got["f"]).save("/content/work/carla_frame_0.png")
print("FRAME", got["f"].shape, "saved /content/work/carla_frame_0.png")
print("VALIDATE_OK")
