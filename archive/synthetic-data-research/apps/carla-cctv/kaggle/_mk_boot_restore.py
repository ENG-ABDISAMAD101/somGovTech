"""Build one-line Kaggle console bootstrap for CARLA restore after wipe."""
from __future__ import annotations

import base64
import zlib
from pathlib import Path

SRC = r'''
import os, json, subprocess
from pathlib import Path
print("=== LIVE RESTORE BOOT ===")
print(os.popen("nvidia-smi -L").read())
egl = "/usr/local/nvidia/lib64/libEGL_nvidia.so.0"
print("EGL", os.path.exists(egl))
icd = Path("/kaggle/working/nvidia-egl-vulkan-icd.json")
icd.write_text(json.dumps({
  "file_format_version": "1.0.1",
  "ICD": {"library_path": egl, "api_version": "1.4.312"},
}, indent=2))
os.environ["VK_ICD_FILENAMES"] = str(icd)
os.environ["VK_DRIVER_FILES"] = str(icd)
print("ICD_OK")
os.makedirs("/kaggle/tmp/carla", exist_ok=True)
tgz = Path("/kaggle/tmp/carla/CARLA_0.9.15.tar.gz")
root = Path("/kaggle/tmp/carla/server0915")
sz = tgz.stat().st_size if tgz.exists() else 0
print("EXIST_ROOT", (root / "CarlaUE4.sh").exists(), "TGZ", tgz.exists(), sz)
if not (root / "CarlaUE4.sh").exists():
  if sz < 1_000_000_000:
    url = "https://carla-releases.s3.us-east-005.backblazeb2.com/Linux/CARLA_0.9.15.tar.gz"
    log = "/kaggle/working/carla_wget.log"
    cmd = f"wget -c --tries=0 --timeout=60 -O {tgz} {url} > {log} 2>&1"
    subprocess.Popen(cmd, shell=True)
    print("WGET_STARTED")
  else:
    print("TGZ_READY", sz)
else:
  print("CARLA_ALREADY_PRESENT")
print("BOOT_OK")
'''

OUT = Path(__file__).with_name("_boot_restore.txt")
cmd = "import base64,zlib; exec(zlib.decompress(base64.b64decode(%r)).decode())" % (
    base64.b64encode(zlib.compress(SRC.encode(), 9)).decode()
)
OUT.write_text(cmd)
print("WROTE", OUT, "len", len(cmd))
