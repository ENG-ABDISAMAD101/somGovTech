"""Download CARLA into /kaggle/working (persists) not /kaggle/tmp."""
from __future__ import annotations
import base64, zlib
from pathlib import Path

SRC = r'''
import os, json, subprocess, time
from pathlib import Path
print("=== WGET TO WORKING ===")
print(os.popen("nvidia-smi -L").read())
egl="/usr/local/nvidia/lib64/libEGL_nvidia.so.0"
icd=Path("/kaggle/working/nvidia-egl-vulkan-icd.json")
icd.write_text(json.dumps({"file_format_version":"1.0.1","ICD":{"library_path":egl,"api_version":"1.4.312"}},indent=2))
os.environ["VK_ICD_FILENAMES"]=str(icd); os.environ["VK_DRIVER_FILES"]=str(icd)
os.makedirs("/kaggle/working/carla", exist_ok=True)
tgz=Path("/kaggle/working/carla/CARLA_0.9.15.tar.gz")
url="https://carla-releases.s3.us-east-005.backblazeb2.com/Linux/CARLA_0.9.15.tar.gz"
log="/kaggle/working/carla_wget.log"
# kill stale wget
os.system("pkill -f CARLA_0.9.15 || true")
time.sleep(1)
# unbuffered progress
print("START_SIZE", tgz.stat().st_size if tgz.exists() else 0, flush=True)
cmd=f"wget -c --progress=dot:giga --tries=0 --timeout=60 -O {tgz} {url} > {log} 2>&1"
subprocess.Popen(cmd, shell=True)
print("WGET_LAUNCHED_WORKING", flush=True)
need=8_386_636_048
for i in range(240):
  sz=tgz.stat().st_size if tgz.exists() else 0
  print(f"PROG {i} size={sz} mb={sz/1e6:.1f}", flush=True)
  if i in (0,1,2) and log and Path(log).exists():
    print("LOG", Path(log).read_text()[-400:], flush=True)
  if sz>=need:
    print("TGZ_READY", sz, flush=True); break
  time.sleep(20)
print("DONE", flush=True)
'''
cmd="import base64,zlib; exec(zlib.decompress(base64.b64decode(%r)).decode())" % (
    base64.b64encode(zlib.compress(SRC.encode(),9)).decode()
)
Path(__file__).with_name("_wget_working.txt").write_text(cmd)
print(len(cmd))

