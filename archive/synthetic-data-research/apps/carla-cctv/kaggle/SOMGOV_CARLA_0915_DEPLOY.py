# %% [markdown]
# # SOMGOV · CARLA 0.9.15 on Kaggle (T4)
# Restore server + matching Python 3.10 API after runtime reset.
# Do not mix 0.9.16 client with 0.9.15 server.

# %% Phase 1 — inspect + Vulkan ICD
import os, shutil, subprocess, textwrap, json, time
from pathlib import Path

print("=== PHASE 1: ENV ===")
print("kernel:", os.popen("python -V").read().strip())
print("python3.12:", os.popen("/usr/bin/python3.12 -V 2>/dev/null || true").read().strip())
print(os.popen("nvidia-smi -L").read())
print("df -h /kaggle /tmp /kaggle/working:")
print(os.popen("df -h /kaggle /tmp /kaggle/working 2>/dev/null | head -20").read())

egl = "/usr/local/nvidia/lib64/libEGL_nvidia.so.0"
assert os.path.exists(egl), f"Missing EGL lib: {egl}"

icd_path = Path("/kaggle/working/nvidia-egl-vulkan-icd.json")
icd_path.write_text(json.dumps({
    "file_format_version": "1.0.1",
    "ICD": {"library_path": egl, "api_version": "1.4.312"},
}, indent=2))
os.environ["VK_ICD_FILENAMES"] = str(icd_path)
os.environ["VK_DRIVER_FILES"] = str(icd_path)
print("ICD:", icd_path.read_text())
print(os.popen("vulkaninfo --summary 2>&1 | head -80").read())
print("PHASE1_OK")

# %% Phase 2 — download + extract CARLA 0.9.15 + launch
import os, subprocess, time, pwd, grp
from pathlib import Path

CARLA_ROOT = Path("/kaggle/tmp/carla/server0915")
CARLA_TGZ = Path("/kaggle/tmp/carla/CARLA_0.9.15.tar.gz")
URL = "https://carla-releases.s3.us-east-005.backblazeb2.com/Linux/CARLA_0.9.15.tar.gz"
# Official GitHub release mirror (fallback)
URL_GH = "https://github.com/carla-simulator/carla/releases/download/0.9.15/CARLA_0.9.15.tar.gz"

os.makedirs("/kaggle/tmp/carla", exist_ok=True)
os.environ["VK_ICD_FILENAMES"] = "/kaggle/working/nvidia-egl-vulkan-icd.json"
os.environ["VK_DRIVER_FILES"] = os.environ["VK_ICD_FILENAMES"]

if not CARLA_ROOT.exists() or not (CARLA_ROOT / "CarlaUE4.sh").exists():
    if not CARLA_TGZ.exists() or CARLA_TGZ.stat().st_size < 1_000_000_000:
        print("Downloading CARLA 0.9.15 (large)…")
        for u in (URL, URL_GH):
            print("TRY", u)
            rc = os.system(f'wget -c --timeout=30 --tries=3 -O "{CARLA_TGZ}" "{u}"')
            if rc == 0 and CARLA_TGZ.exists() and CARLA_TGZ.stat().st_size > 1_000_000_000:
                break
        assert CARLA_TGZ.exists() and CARLA_TGZ.stat().st_size > 1_000_000_000, "download failed"
    print("Extracting…", CARLA_TGZ.stat().st_size)
    os.makedirs(CARLA_ROOT, exist_ok=True)
    # Archive often extracts as CARLA_0.9.15/ or flat — normalize into server0915
    rc = os.system(f'tar -xzf "{CARLA_TGZ}" -C /kaggle/tmp/carla')
    assert rc == 0, "tar failed"
    # Move contents into server0915
    candidates = list(Path("/kaggle/tmp/carla").glob("**/CarlaUE4.sh"))
    print("CarlaUE4.sh candidates:", candidates)
    src = candidates[0].parent
    if src.resolve() != CARLA_ROOT.resolve():
        if CARLA_ROOT.exists():
            shutil.rmtree(CARLA_ROOT)
        shutil.move(str(src), str(CARLA_ROOT))
    assert (CARLA_ROOT / "CarlaUE4.sh").exists()
print("CARLA_ROOT OK:", CARLA_ROOT)

# non-root user
import shutil
if not any(p.pw_name == "carla" for p in __import__("pwd").getpwall()):
    os.system("useradd -m -u 1001 -s /bin/bash carla || true")
os.system(f"chown -R carla:carla {CARLA_ROOT} /kaggle/tmp/carla || true")
os.system("mkdir -p /tmp/carla-runtime && chown -R carla:carla /tmp/carla-runtime")

# kill old
os.system("pkill -f CarlaUE4 || true")
time.sleep(2)

# UE4 refuses root; needs NVIDIA userspace on LD_LIBRARY_PATH or it exits after xdg-user-dir
os.system("mkdir -p /home/carla/run && chown -R carla:carla /home/carla")
log = Path("/home/carla/run/carla0915.log")
nv_lib = "/usr/local/nvidia/lib64"
cmd = (
    f"sudo -u carla env HOME=/home/carla "
    f"LD_LIBRARY_PATH={nv_lib} "
    f"VK_ICD_FILENAMES={os.environ['VK_ICD_FILENAMES']} "
    f"VK_DRIVER_FILES={os.environ['VK_DRIVER_FILES']} "
    f"DISPLAY= "
    f"{CARLA_ROOT}/CarlaUE4.sh -RenderOffScreen -nosound -vulkan -quality-level=Low "
    f"-carla-rpc-port=2000 -carla-streaming-port=2001 "
    f"> {log} 2>&1"
)
print("LAUNCH:", cmd)
subprocess.Popen(cmd, shell=True)
print("Waiting for RPC…")
open_ok = False
for i in range(90):
    time.sleep(2)
    r = os.popen("ss -lntp 2>/dev/null | grep ':2000' || true").read()
    if ":2000" in r:
        open_ok = True
        print("RPC OPEN at", i * 2, "s")
        print(r)
        break
    if i % 10 == 0:
        print(f"…{i*2}s", os.popen(f"tail -n 5 {log} 2>/dev/null").read())
print("CARLA PROCESS:", os.popen("pgrep -af CarlaUE4 | head").read() or "NONE")
print("RPC:", "OPEN" if open_ok else "CLOSED")
if not open_ok:
    print("--- LOG TAIL ---")
    print(os.popen(f"tail -n 80 {log}").read())
assert open_ok, "CARLA RPC did not open"
print("PHASE2_OK")

# %% Phase 3 — Python 3.10 + matching carla==0.9.15 API
import os, subprocess
from pathlib import Path

print("=== PHASE 3: Python API 0.9.15 ===")
MINI = Path("/kaggle/working/miniconda")
ENV = MINI / "envs" / "carla310"
if not (ENV / "bin" / "python").exists():
    installer = Path("/kaggle/working/Miniconda3.sh")
    if not installer.exists():
        os.system(
            f'wget -q -O {installer} '
            "https://repo.anaconda.com/miniconda/Miniconda3-py310_24.9.2-0-Linux-x86_64.sh"
        )
    os.system(f"bash {installer} -b -p {MINI}")
    os.system(f"{MINI}/bin/conda create -y -n carla310 python=3.10 pip")

py = ENV / "bin" / "python"
pip = ENV / "bin" / "pip"
assert py.exists(), py

# gezp cp310 wheel needs libtiff.so.5; Kaggle often only has .so.6
os.system(
    "ln -sf /lib/x86_64-linux-gnu/libtiff.so.6 /usr/lib/x86_64-linux-gnu/libtiff.so.5; "
    "ldconfig || true"
)

# Prefer official PyPI 0.9.15; fallback to gezp cp310 wheel (same API version)
rc = os.system(f"{pip} install -U pip wheel")
rc = os.system(f"{pip} install --force-reinstall 'carla==0.9.15'")
if rc != 0:
    whl = Path("/kaggle/working/carla-0.9.15-cp310-cp310-linux_x86_64.whl")
    os.system(
        f'wget -c -O {whl} '
        "https://github.com/gezp/carla_ros/releases/download/carla-0.9.15-ubuntu-22.04/"
        "carla-0.9.15-cp310-cp310-linux_x86_64.whl"
    )
    assert whl.exists() and whl.stat().st_size > 1_000_000
    assert os.system(f"{pip} install --force-reinstall {whl}") == 0

print(os.popen(f"{py} -c \"import carla; print('client', carla.__file__)\"").read())
Path("/kaggle/working/carla310_python.txt").write_text(str(py))
print("PHASE3_OK", py)

# %% Phase 4 — version match + world
import os
from pathlib import Path

py = Path("/kaggle/working/carla310_python.txt").read_text().strip()
script = r'''
import carla, time
client = carla.Client("127.0.0.1", 2000)
client.set_timeout(30.0)
sv = client.get_server_version()
cv = client.get_client_version()
print("SERVER:", sv)
print("CLIENT:", cv)
assert "0.9.15" in str(sv), sv
assert "0.9.15" in str(cv), cv
world = client.get_world()
print("MAP:", world.get_map().name)
vehicles = world.get_blueprint_library().filter("vehicle.*")
print("AVAILABLE VEHICLES:", len(vehicles))
assert len(vehicles) > 0
print("PHASE4_OK")
'''
Path("/kaggle/working/phase4_validate.py").write_text(script)
rc = os.system(f"{py} /kaggle/working/phase4_validate.py")
assert rc == 0, "phase4 failed"
print("done", rc)

# %% Phase 5 — spawn 10 vehicles + camera frame
import os
from pathlib import Path

py = Path("/kaggle/working/carla310_python.txt").read_text().strip()
script = r'''
import carla, random, time
from pathlib import Path
import numpy as np

client = carla.Client("127.0.0.1", 2000)
client.set_timeout(30.0)
world = client.get_world()
bp_lib = world.get_blueprint_library()
tm = client.get_trafficmanager(8000)
tm.set_synchronous_mode(False)

# cleanup previous
for a in world.get_actors().filter("vehicle.*"):
    a.destroy()
for a in world.get_actors().filter("sensor.camera.rgb"):
    a.destroy()

spawns = world.get_map().get_spawn_points()
random.shuffle(spawns)
veh_bps = bp_lib.filter("vehicle.*")
batch = []
actors = []
for i, sp in enumerate(spawns[:12]):
    bp = random.choice(veh_bps)
    if bp.has_attribute("color"):
        bp.set_attribute("color", random.choice(bp.get_attribute("color").recommended_values))
    actor = world.try_spawn_actor(bp, sp)
    if actor:
        actor.set_autopilot(True, tm.get_port())
        actors.append(actor)
print("SPAWNED:", len(actors))
assert len(actors) >= 10

cam_bp = bp_lib.find("sensor.camera.rgb")
cam_bp.set_attribute("image_size_x", "1280")
cam_bp.set_attribute("image_size_y", "720")
cam_bp.set_attribute("fov", "90")
transform = carla.Transform(carla.Location(x=-6, z=3), carla.Rotation(pitch=-12))
cam = world.spawn_actor(cam_bp, transform, attach_to=actors[0])

frames = {"n": 0, "path": None}

def on_image(image):
    if frames["n"] >= 3:
        return
    arr = np.frombuffer(image.raw_data, dtype=np.uint8)
    arr = arr.reshape((image.height, image.width, 4))[:, :, :3]
    out = Path("/kaggle/working/carla_frame_%d.png" % frames["n"])
    # write via PIL if available else raw ppm
    try:
        from PIL import Image
        Image.fromarray(arr[:, :, ::-1]).save(out)  # BGRA->RGB approx via BGR slice
    except Exception:
        out = Path("/kaggle/working/carla_frame_%d.npy" % frames["n"])
        np.save(out, arr)
    frames["n"] += 1
    frames["path"] = str(out)
    print("FRAME", frames["n"], out, "shape", arr.shape, "mean", float(arr.mean()))

cam.listen(on_image)
t0 = time.time()
while frames["n"] < 3 and time.time() - t0 < 25:
    time.sleep(0.2)
cam.stop()
cam.destroy()
print("GPU:")
import os
print(os.popen("nvidia-smi --query-gpu=utilization.gpu,memory.used --format=csv").read())
assert frames["n"] >= 1, "no camera frames"
print("PHASE5_OK frames=", frames["n"], "last=", frames["path"])
'''
Path("/kaggle/working/phase5_demo.py").write_text(script)
rc = os.system(f"{py} /kaggle/working/phase5_demo.py")
assert rc == 0
print("ALL_DONE")
