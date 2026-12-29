"""Long-running Kaggle console: ICD + wget + progress loop (keeps session alive)."""
from __future__ import annotations

import base64
import zlib
from pathlib import Path

SRC = r'''
import os, json, subprocess, time
from pathlib import Path
print("=== KEEPALIVE WGET ===")
print(os.popen("nvidia-smi -L").read())
egl="/usr/local/nvidia/lib64/libEGL_nvidia.so.0"
icd=Path("/kaggle/working/nvidia-egl-vulkan-icd.json")
icd.write_text(json.dumps({"file_format_version":"1.0.1","ICD":{"library_path":egl,"api_version":"1.4.312"}},indent=2))
os.environ["VK_ICD_FILENAMES"]=str(icd); os.environ["VK_DRIVER_FILES"]=str(icd)
os.makedirs("/kaggle/tmp/carla", exist_ok=True)
tgz=Path("/kaggle/tmp/carla/CARLA_0.9.15.tar.gz")
url="https://carla-releases.s3.us-east-005.backblazeb2.com/Linux/CARLA_0.9.15.tar.gz"
log="/kaggle/working/carla_wget.log"
running=os.popen("pgrep -af wget || true").read()
if "CARLA_0.9.15" not in running:
  subprocess.Popen(f"wget -c --tries=0 --timeout=60 -O {tgz} {url} > {log} 2>&1", shell=True)
  print("WGET_LAUNCHED")
else:
  print("WGET_ALREADY")
# Keep session alive and report until TGZ >= ~3.5GB or 90 min
need=3_500_000_000
for i in range(180):
  sz=tgz.stat().st_size if tgz.exists() else 0
  print(f"PROG {i} size={sz} mb={sz/1e6:.1f}")
  if sz >= need:
    print("TGZ_READY", sz)
    break
  time.sleep(30)
print("LOOP_DONE")
'''

cmd = "import base64,zlib; exec(zlib.decompress(base64.b64decode(%r)).decode())" % (
    base64.b64encode(zlib.compress(SRC.encode(), 9)).decode()
)
Path(__file__).with_name("_keepalive_wget.txt").write_text(cmd)
print("len", len(cmd))
print(cmd)
