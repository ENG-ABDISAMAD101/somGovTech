"""Start wget in background only (no sleep loop) so console returns immediately."""
from __future__ import annotations
import base64, zlib
from pathlib import Path
SRC = r'''
import os, json, subprocess, time
from pathlib import Path
print("=== BG WGET ===", flush=True)
print(os.popen("nvidia-smi -L").read(), flush=True)
egl="/usr/local/nvidia/lib64/libEGL_nvidia.so.0"
icd=Path("/kaggle/working/nvidia-egl-vulkan-icd.json")
icd.write_text(json.dumps({"file_format_version":"1.0.1","ICD":{"library_path":egl,"api_version":"1.4.312"}},indent=2))
os.environ["VK_ICD_FILENAMES"]=str(icd); os.environ["VK_DRIVER_FILES"]=str(icd)
os.makedirs("/kaggle/working/carla", exist_ok=True)
tgz=Path("/kaggle/working/carla/CARLA_0.9.15.tar.gz")
log=Path("/kaggle/working/carla_wget.log")
url="https://carla-releases.s3.us-east-005.backblazeb2.com/Linux/CARLA_0.9.15.tar.gz"
os.system("pkill -f CARLA_0.9.15 || true"); time.sleep(1)
# use nohup so it survives console return
os.system(f"nohup wget -c --tries=0 --timeout=60 -O {tgz} {url} > {log} 2>&1 &")
time.sleep(2)
print("SIZE", tgz.stat().st_size if tgz.exists() else 0, flush=True)
print("LOG", (log.read_text()[-500:] if log.exists() else "none"), flush=True)
print("PS", os.popen("pgrep -af wget || true").read(), flush=True)
print("BG_OK", flush=True)
'''
cmd="import base64,zlib; exec(zlib.decompress(base64.b64decode(%r)).decode())" % (
    base64.b64encode(zlib.compress(SRC.encode(),9)).decode()
)
Path(__file__).with_name("_wget_bg_only.txt").write_text(cmd)
print(len(cmd))
print(cmd)
