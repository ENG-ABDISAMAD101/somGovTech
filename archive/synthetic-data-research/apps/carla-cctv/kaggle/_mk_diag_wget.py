import base64, zlib
from pathlib import Path
SRC = r'''
import os
from pathlib import Path
print("=== DIAG ===")
print("circle-ish session ok")
print(os.popen("nvidia-smi -L").read())
tgz=Path("/kaggle/tmp/carla/CARLA_0.9.15.tar.gz")
log=Path("/kaggle/working/carla_wget.log")
print("TGZ", tgz.exists(), tgz.stat().st_size if tgz.exists() else 0)
print("LOG_EXISTS", log.exists())
if log.exists():
  print(log.read_text()[-1200:])
print("WGET", os.popen("pgrep -af wget || true").read())
print("DF", os.popen("df -h /kaggle/tmp /kaggle/working | head").read())
# quick connectivity probe
print(os.popen("curl -I -m 15 https://carla-releases.s3.us-east-005.backblazeb2.com/Linux/CARLA_0.9.15.tar.gz 2>&1 | head -20").read())
print(os.popen("curl -I -m 15 https://github.com/carla-simulator/carla/releases/download/0.9.15/CARLA_0.9.15.tar.gz 2>&1 | head -20").read())
print("DIAG_OK")
'''
cmd = "import base64,zlib; exec(zlib.decompress(base64.b64decode(%r)).decode())" % (
    base64.b64encode(zlib.compress(SRC.encode(), 9)).decode()
)
Path(__file__).with_name("_diag_wget.txt").write_text(cmd)
print(len(cmd))
print(cmd)
