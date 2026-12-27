"""Pack Phase 4 modules for Kaggle console upload (zlib+b64)."""
from __future__ import annotations

import base64
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
files = [
    ROOT / "carla_cctv" / "__init__.py",
    ROOT / "carla_cctv" / "plates.py",
    ROOT / "carla_cctv" / "anpr_pipeline.py",
    ROOT / "carla_cctv" / "tax_verify.py",
    Path(__file__).resolve().parent / "phase4_mini.py",
]

# Simple tar-like: filename\0size\0payload repeated, then zlib
parts: list[bytes] = []
for f in files:
    data = f.read_bytes()
    # store relative name under /kaggle/working/
    if f.name == "phase4_mini.py":
        name = "phase4_mini.py"
    else:
        name = f"carla_cctv/{f.name}"
    nb = name.encode()
    parts.append(len(nb).to_bytes(2, "big") + nb + len(data).to_bytes(4, "big") + data)

blob = zlib.compress(b"".join(parts), 9)
b64 = base64.b64encode(blob).decode()
Path("_phase4_pack.b64").write_text(b64)
print("files", len(files), "b64", len(b64))
