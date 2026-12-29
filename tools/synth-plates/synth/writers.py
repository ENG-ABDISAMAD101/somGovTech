"""Annotation, image and manifest writers. Files are streamed to disk one sample at a time."""

from __future__ import annotations

import hashlib
import json
import platform
import sys
from pathlib import Path
from typing import Any

import numpy as np
import PIL
from PIL import features

from . import GENERATOR_VERSION, NOTICE, SCHEMA


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def canonical_json(obj: Any) -> bytes:
    return (json.dumps(obj, indent=2, sort_keys=True, ensure_ascii=False) + "\n").encode("utf-8")


def peak_rss_mb() -> float | None:
    """Peak resident memory of this process in MB (None where the platform gives no answer)."""
    try:
        import resource  # POSIX

        kb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        return round(kb / (1024 if sys.platform != "darwin" else 1024 * 1024), 1)
    except ImportError:
        pass
    try:  # Windows
        import ctypes
        from ctypes import wintypes

        class PMC(ctypes.Structure):
            _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD), ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t), ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t), ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t), ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t)]

        pmc = PMC()
        pmc.cb = ctypes.sizeof(PMC)
        k32 = ctypes.WinDLL("kernel32")
        psapi = ctypes.WinDLL("psapi")
        k32.GetCurrentProcess.restype = wintypes.HANDLE
        psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(PMC), wintypes.DWORD]
        if psapi.GetProcessMemoryInfo(k32.GetCurrentProcess(), ctypes.byref(pmc), pmc.cb):
            return round(pmc.PeakWorkingSetSize / (1024 * 1024), 1)
    except Exception:  # noqa: BLE001
        pass
    return None


def environment_info() -> dict[str, Any]:
    return {
        "python": sys.version.split()[0],
        "platform": platform.platform(),
        "pillow": PIL.__version__,
        "numpy": np.__version__,
        "jpeg_library": features.version("jpg"),
        "zlib": features.version("zlib"),
        "freetype": features.version("freetype2"),
        "generator_version": GENERATOR_VERSION,
    }


class DatasetWriter:
    """Writes files under `root`, remembering each file's SHA-256 (excluding manifest and run report)."""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.hashes: dict[str, str] = {}
        self.bytes_written = 0

    def write(self, rel: str, data: bytes) -> None:
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        self.hashes[rel] = sha256_bytes(data)
        self.bytes_written += len(data)

    def write_json(self, rel: str, obj: Any) -> None:
        self.write(rel, canonical_json(obj))

    def write_text(self, rel: str, text: str) -> None:
        self.write(rel, text.replace("\r\n", "\n").encode("utf-8"))


def yolo_line(cls: int, box: tuple[float, float, float, float]) -> str:
    cx, cy, w, h = box
    return f"{cls} {cx:.6f} {cy:.6f} {w:.6f} {h:.6f}\n"


def data_yaml(names: list[str]) -> str:
    body = "\n".join(f"  {i}: {n}" for i, n in enumerate(names))
    return f"# SYNTHETIC DEMO DATA. Fictional plates only.\npath: .\ntrain: images/train\nval: images/val\ntest: images/test\nnames:\n{body}\n"


def dataset_notice(dataset_id: str) -> str:
    return (
        f"# {dataset_id}: SYNTHETIC DEMO DATASET\n\n{NOTICE}\n\n"
        "- Every plate image carries a magenta/black DEMO strip with white capitals reading DEMO and SYNTHETIC (at least 10 px tall in accepted images).\n"
        "- The strip is outside the OCR region; OCR ground truth never contains it.\n"
        "- Plate layouts are generic fictional designs, not verified Somali standards. No seals, emblems, QR codes or security features are reproduced.\n"
        "- Registry/tax fixtures live in `fixtures/` under the `synfx-` namespace and must never be imported into an operational database.\n"
        "- Tax status is never predicted from an image; it comes only from a deterministic registry lookup.\n"
        f"- Schema: {SCHEMA}. This pilot validates the generator; it is not production training data.\n"
    )
