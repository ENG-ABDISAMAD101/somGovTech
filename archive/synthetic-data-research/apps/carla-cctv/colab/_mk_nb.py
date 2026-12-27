import json, zipfile, pathlib
here = pathlib.Path(__file__).parent
root = here.parent
# ---- pack ----
z = zipfile.ZipFile(here/"somgov_pack.zip", "w", zipfile.ZIP_DEFLATED)
for p in (root/"carla_cctv").glob("*.py"):
    z.write(p, f"carla_cctv/{p.name}")
for n in ("phase4_mini.py", "phase9_bench_live.py"):
    z.write(here/n, n)
z.close()

C = []
def md(t): C.append({"cell_type":"markdown","metadata":{},"source":t.splitlines(True)})
def code(t): C.append({"cell_type":"code","metadata":{},"execution_count":None,"outputs":[],"source":t.strip("\n").splitlines(True)})

md("# SOMGOV · CARLA 0.9.15 on Google Colab (Tesla T4)\nRun cells top→bottom. Every CARLA record is `source: simulated`. OCR never sees ground truth. Secrets: add `CV_INGEST_TOKEN` in Colab *Secrets* (left key icon); it is never printed.")

code('''
# CELL A - environment verification
import os, sys, shutil, subprocess, json, urllib.request
def sh(c): return subprocess.run(c, shell=True, capture_output=True, text=True).stdout.strip()
print("python", sys.version.split()[0])
print(sh("nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader"))
print(sh("nvidia-smi | head -4 | tail -2"))
print("disk /content free GB:", round(shutil.disk_usage("/content").free/1e9,1))
print("user:", sh("id -un"))
print(sh("curl -sI -m 20 https://carla-releases.s3.us-east-005.backblazeb2.com/Linux/CARLA_0.9.15.tar.gz | head -1"))
os.makedirs("/content/carla", exist_ok=True); os.makedirs("/content/work", exist_ok=True)
assert "T4" in sh("nvidia-smi -L"), "not a T4"
print("CELL_A_OK")
''')

code('''
# CELL B - resumable detached download (returns immediately). Re-run CELL B2 to watch progress.
import os, subprocess
URL = "https://carla-releases.s3.us-east-005.backblazeb2.com/Linux/CARLA_0.9.15.tar.gz"
TGZ = "/content/carla/CARLA_0.9.15.tar.gz"; EXPECT = 8386636048
have = os.path.getsize(TGZ) if os.path.exists(TGZ) else 0
if have != EXPECT:
    subprocess.Popen(f"setsid nohup wget -c --progress=dot:giga --tries=0 --timeout=60 -O {TGZ} {URL} > /content/carla_wget.log 2>&1 &", shell=True)
    print("download started/resumed from", have)
else:
    print("already complete")
''')

code('''
# CELL B2 - progress / integrity (instant). Safe to re-run.
import os
TGZ = "/content/carla/CARLA_0.9.15.tar.gz"; EXPECT = 8386636048
s = os.path.getsize(TGZ) if os.path.exists(TGZ) else 0
print(f"{s/1e6:.0f} / {EXPECT/1e6:.0f} MB ({100*s/EXPECT:.1f}%)", "COMPLETE" if s == EXPECT else "")
print(open("/content/carla_wget.log").read()[-200:] if os.path.exists("/content/carla_wget.log") else "")
''')

code('''
# CELL C1 - extract ONLY if archive size is exact (detached, then poll with C2)
import os, subprocess
TGZ = "/content/carla/CARLA_0.9.15.tar.gz"; EXPECT = 8386636048
assert os.path.exists(TGZ) and os.path.getsize(TGZ) == EXPECT, "archive incomplete - not extracting"
if not os.path.exists("/content/carla/server/CarlaUE4.sh"):
    os.makedirs("/content/carla/server", exist_ok=True)
    subprocess.Popen("cd /content/carla/server && setsid nohup sh -c 'tar xzf ../CARLA_0.9.15.tar.gz && touch /content/carla/.extracted' > /content/carla_tar.log 2>&1 &", shell=True)
    print("extracting (detached)")
else:
    print("already extracted")
''')

code('''
# CELL C2 - extraction status + install matching Python 3.10 client (carla==0.9.15)
import os, subprocess
def sh(c): return subprocess.run(c, shell=True, capture_output=True, text=True)
print("extracted:", os.path.exists("/content/carla/.extracted"), "CarlaUE4.sh:", os.path.exists("/content/carla/server/CarlaUE4.sh"))
assert os.path.exists("/content/carla/.extracted"), "still extracting - re-run C2 in a minute"
M = "/content/miniconda"
if not os.path.exists(f"{M}/envs/carla310/bin/python"):
    sh("wget -q -O /content/mc.sh https://repo.anaconda.com/miniconda/Miniconda3-py310_24.9.2-0-Linux-x86_64.sh")
    print(sh(f"bash /content/mc.sh -b -p {M}").stdout[-200:])
    print(sh(f"{M}/bin/conda create -y -n carla310 python=3.10 pip").stdout[-200:])
PY = f"{M}/envs/carla310/bin/python"
print(sh(f"{PY} -m pip install -q 'carla==0.9.15' numpy opencv-python-headless pillow ultralytics easyocr").stderr[-300:])
print(sh(f"{PY} -c 'import carla;print(carla.__file__)'"))
open("/content/work/py.txt","w").write(PY)
print("CELL_C_OK", PY)
''')

code('''
# CELL D1 - Vulkan/EGL + non-root user (UE4 refuses root). Discovers the real NVIDIA libs, installs only libvulkan1 if missing.
import os, json, glob, subprocess
def sh(c): return subprocess.run(c, shell=True, capture_output=True, text=True)
sh("apt-get install -y -qq libvulkan1 vulkan-tools libsdl2-2.0-0 xdg-user-dirs sudo > /dev/null 2>&1")
cands = glob.glob("/usr/lib*/**/libEGL_nvidia.so.0", recursive=True) + glob.glob("/usr/lib*/**/libGLX_nvidia.so.0", recursive=True) + glob.glob("/usr/local/nvidia/**/libEGL_nvidia.so.0", recursive=True)
print("nvidia GL libs:", cands)
existing = glob.glob("/usr/share/vulkan/icd.d/*nvidia*") + glob.glob("/etc/vulkan/icd.d/*nvidia*")
print("existing nvidia ICD files:", existing)
lib = next((c for c in cands if "GLX" in c), cands[0] if cands else None)
assert lib, "no NVIDIA GL/EGL library found - see ENV report"
icd = "/content/work/nvidia_icd.json"
json.dump({"file_format_version":"1.0.1","ICD":{"library_path":lib,"api_version":"1.3.277"}}, open(icd,"w"))
sh("id carla >/dev/null 2>&1 || useradd -m -u 1001 -s /bin/bash carla")
sh("chown -R carla:carla /content/carla /content/work; chmod -R a+rwX /content/work")
os.environ["VK_ICD_FILENAMES"] = icd
print(sh("VK_ICD_FILENAMES=%s vulkaninfo --summary 2>&1 | grep -i -E 'deviceName|apiVersion|ERROR' | head" % icd).stdout)
print("CELL_D1_DONE")
''')

code('''
# CELL D2 - start CARLA server detached + verify RPC and versions (do not trust process-alive alone)
import os, time, subprocess
def sh(c): return subprocess.run(c, shell=True, capture_output=True, text=True).stdout
sh("pkill -f CarlaUE4 || true"); time.sleep(2)
lib_dirs = ":".join(sorted({os.path.dirname(p) for p in __import__("glob").glob("/usr/lib*/**/libnvidia-glcore*", recursive=True)}))
cmd = ("cd /content/carla/server && sudo -u carla env HOME=/home/carla DISPLAY= "
       f"LD_LIBRARY_PATH={lib_dirs}:/usr/lib64-nvidia:/usr/local/nvidia/lib64 "
       "VK_ICD_FILENAMES=/content/work/nvidia_icd.json VK_DRIVER_FILES=/content/work/nvidia_icd.json "
       "./CarlaUE4.sh -RenderOffScreen -nosound -vulkan -quality-level=Low -carla-rpc-port=2000 -carla-streaming-port=2001 "
       "> /content/work/carla_server.log 2>&1")
subprocess.Popen(f"setsid nohup sh -c '{cmd}' &", shell=True)
for i in range(60):
    time.sleep(3)
    if ":2000" in sh("ss -lnt | grep ':2000' || true"): print("RPC OPEN after", i*3, "s"); break
else:
    print(sh("tail -n 40 /content/work/carla_server.log")); raise SystemExit("RPC never opened")
PY = open("/content/work/py.txt").read()
open("/content/work/validate.py","w").write(\'\'\'
import carla
c = carla.Client("127.0.0.1", 2000); c.set_timeout(60)
sv, cv = c.get_server_version(), c.get_client_version()
print("SERVER", sv, "CLIENT", cv); assert "0.9.15" in sv and "0.9.15" in cv
w = c.load_world("Town10HD_Opt"); print("MAP", w.get_map().name)
print("VALIDATE_OK")
\'\'\')
print(sh(f"{PY} /content/work/validate.py 2>&1 | tail -8"))
print(sh("pgrep -af CarlaUE4 | head -3"))
''')

code('''
# CELL E0 - upload somgov_pack.zip (from the repo: apps/carla-cctv/colab/somgov_pack.zip) then unpack
import os, subprocess
if not os.path.exists("/content/somgov_pack.zip"):
    from google.colab import files
    files.upload()   # choose somgov_pack.zip
print(subprocess.run("cd /content/work && unzip -oq /content/somgov_pack.zip && ls", shell=True, capture_output=True, text=True).stdout)
''')

code('''
# CELL E1 - spawn 15 vehicles in Town10HD_Opt, plates, RGB frames, vehicle/plate detect, OCR (Phase 4, live)
import subprocess, os
PY = open("/content/work/py.txt").read()
env = "SOMGOV_WORK=/content/work SOMGOV_PY=%s PYTHONPATH=/content/work" % PY
r = subprocess.run(f"cd /content/work && {env} {PY} phase4_mini.py 2>&1 | tail -40", shell=True, capture_output=True, text=True)
print(r.stdout[-6000:])
''')

code('''
# CELL E2 - Phase 9 live benchmark (moving vehicles, GPU util/VRAM, FPS/latency)
import subprocess
PY = open("/content/work/py.txt").read()
env = "SOMGOV_WORK=/content/work PYTHONPATH=/content/work"
r = subprocess.run(f"cd /content/work && {env} {PY} phase9_bench_live.py 2>&1 | tail -40", shell=True, capture_output=True, text=True)
print(r.stdout[-4000:])
''')

code('''
# CELL F - publish REAL OCR events to SOMGOV (source=simulated). Token from Colab Secrets; never printed.
import os, subprocess, urllib.request, json
API = "https://let-positive-places-returning.trycloudflare.com"
print("health:", urllib.request.urlopen(API + "/health", timeout=20).read().decode()[:160])
try:
    from google.colab import userdata
    tok = userdata.get("CV_INGEST_TOKEN")
except Exception:
    tok = None
env = dict(os.environ, SOMGOV_WORK="/content/work", PYTHONPATH="/content/work", SOMGOV_API_URL=API, SOMGOV_PUBLISH="1")
if tok: env["CV_INGEST_TOKEN"] = tok          # else bridge_publish falls back to its repo default dev token
PY = open("/content/work/py.txt").read()
r = subprocess.run(f"cd /content/work && {PY} phase4_mini.py 2>&1 | grep -E 'PUBLISH|PHASE4|VEHICLES|PLATES' ", shell=True, capture_output=True, text=True, env=env)
print(r.stdout[-2000:])
''')

nb = {"cells": C, "metadata": {"accelerator":"GPU","colab":{"gpuType":"T4","provenance":[]},"kernelspec":{"name":"python3","display_name":"Python 3"},"language_info":{"name":"python"}}, "nbformat":4, "nbformat_minor":0}
(here/"SOMGOV_CARLA_0915_COLAB.ipynb").write_text(json.dumps(nb, indent=1))
print("ok", len(C), "cells")
