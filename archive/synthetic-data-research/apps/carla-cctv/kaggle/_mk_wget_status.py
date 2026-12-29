"""One-liner: check CARLA wget progress."""
import base64
import zlib
from pathlib import Path

SRC = r'''
import os
from pathlib import Path
tgz = Path("/kaggle/tmp/carla/CARLA_0.9.15.tar.gz")
log = Path("/kaggle/working/carla_wget.log")
print("TGZ", tgz.exists(), tgz.stat().st_size if tgz.exists() else 0)
print("LOG_TAIL")
print(log.read_text()[-800:] if log.exists() else "no log")
print("WGET_PS", os.popen("pgrep -af wget || true").read())
print("SESSION", os.popen("nvidia-smi --query-gpu=utilization.gpu,memory.used --format=csv,noheader").read())
'''
cmd = "import base64,zlib; exec(zlib.decompress(base64.b64decode(%r)).decode())" % (
    base64.b64encode(zlib.compress(SRC.encode(), 9)).decode()
)
Path(__file__).with_name("_wget_status.txt").write_text(cmd)
print(len(cmd))
print(cmd)
