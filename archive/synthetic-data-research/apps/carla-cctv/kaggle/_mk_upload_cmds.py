from __future__ import annotations

import base64
import zlib
from pathlib import Path

chunks = sorted(Path(".").glob("_p4pack*.txt"), key=lambda p: p.name)
for i, c in enumerate(chunks):
    mode = "w" if i == 0 else "a"
    data = c.read_text()
    cmd = (
        f"open('/kaggle/working/phase4_pack.b64','{mode}').write({data!r}); "
        f"print('PACK{i}', {len(data)})"
    )
    Path(f"_up{i}.txt").write_text(cmd)
    print("up", i, len(cmd))

unpack_src = """
import base64, zlib
from pathlib import Path
raw = base64.b64decode(open('/kaggle/working/phase4_pack.b64', 'rb').read())
blob = zlib.decompress(raw)
i = 0
n = 0
while i < len(blob):
    nl = int.from_bytes(blob[i:i+2], 'big'); i += 2
    name = blob[i:i+nl].decode(); i += nl
    dl = int.from_bytes(blob[i:i+4], 'big'); i += 4
    data = blob[i:i+dl]; i += dl
    p = Path('/kaggle/working') / name
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(data)
    n += 1
    print('WROTE', name, len(data))
print('UNPACKED', n)
"""
up_cmd = "import base64,zlib; exec(zlib.decompress(base64.b64decode(%r)).decode())" % (
    base64.b64encode(zlib.compress(unpack_src.encode(), 9)).decode()
)
Path("_unpack_one.txt").write_text(up_cmd)
print("unpack", len(up_cmd))
