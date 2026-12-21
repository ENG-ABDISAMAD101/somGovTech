"""Start resumable CARLA download onto overlay /tmp (working is only 20G)."""
from __future__ import annotations
import base64, zlib
from pathlib import Path

SRC = r'''
import os, json, time
from pathlib import Path
os.makedirs("/tmp/carla", exist_ok=True)
tgz = Path("/tmp/carla/CARLA_0.9.15.tar.gz")
log = Path("/kaggle/working/carla_wget.log")
url = "https://carla-releases.s3.us-east-005.backblazeb2.com/Linux/CARLA_0.9.15.tar.gz"
# do not kill if already downloading
ps = os.popen("pgrep -af 'wget.*CARLA_0.9.15' || true").read().strip()
if not ps:
    os.system(f"nohup wget -c --tries=0 --timeout=60 --retry-connrefused -O {tgz} {url} > {log} 2>&1 &")
    time.sleep(3)
sz = tgz.stat().st_size if tgz.exists() else 0
print(json.dumps({
  "launched": True,
  "size": sz,
  "ps": os.popen("pgrep -af wget || true").read().strip(),
  "log": (log.read_text()[-500:] if log.exists() else "nolog"),
}))
'''
cmd = "import base64,zlib; exec(zlib.decompress(base64.b64decode(%r)).decode())" % (
    base64.b64encode(zlib.compress(SRC.encode(), 9)).decode()
)
Path(__file__).with_name("_wget_tmp.txt").write_text(cmd)
print(len(cmd))
print(cmd)
