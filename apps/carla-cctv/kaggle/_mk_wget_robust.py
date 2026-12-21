"""Robust background download with immediate log + start_new_session."""
from __future__ import annotations
import base64, zlib
from pathlib import Path

SRC = r'''
import os, json, time, subprocess
from pathlib import Path
Path("/kaggle/working/carla").mkdir(parents=True, exist_ok=True)
Path("/tmp/carla").mkdir(parents=True, exist_ok=True)
tgz = Path("/tmp/carla/CARLA_0.9.15.tar.gz")
logp = Path("/kaggle/working/carla_wget.log")
url = "https://carla-releases.s3.us-east-005.backblazeb2.com/Linux/CARLA_0.9.15.tar.gz"
logp.write_text(f"launch {time.time()} size={tgz.stat().st_size if tgz.exists() else 0}\n")
ps = subprocess.getoutput("pgrep -af 'wget -c' || true")
if "CARLA_0.9.15" not in ps:
    lf = open(logp, "a", buffering=1)
    subprocess.Popen(
        ["wget","-c","--tries=0","--timeout=60","--retry-connrefused","-O",str(tgz),url],
        stdout=lf, stderr=lf, start_new_session=True,
    )
time.sleep(4)
sz = tgz.stat().st_size if tgz.exists() else 0
print(json.dumps({
  "size": sz,
  "ps": subprocess.getoutput("pgrep -af wget || true"),
  "log": logp.read_text()[-700:],
  "tmp_ok": Path("/tmp/carla").exists(),
}))
'''
cmd = "import base64,zlib; exec(zlib.decompress(base64.b64decode(%r)).decode())" % (
    base64.b64encode(zlib.compress(SRC.encode(), 9)).decode()
)
Path(__file__).with_name("_wget_robust.txt").write_text(cmd)
print(len(cmd))
print(cmd)
