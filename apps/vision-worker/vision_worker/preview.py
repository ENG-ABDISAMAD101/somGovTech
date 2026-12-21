from __future__ import annotations

import shutil
import subprocess
from pathlib import Path


def _ffmpeg_bin() -> str | None:
    # Prefer the bundled build: an old ffmpeg on PATH rejects scale=...:-2.
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return shutil.which("ffmpeg")


def generate_preview_mp4(src: str | Path, dest: str | Path, *, max_width: int = 1280, crf: int = 25) -> Path | None:
    """Lightweight H.264 preview for progressive HTML5 playback. Returns dest or None."""
    ffmpeg = _ffmpeg_bin()
    if not ffmpeg:
        print("ffmpeg unavailable — skipping preview encode", flush=True)
        return None
    src_p = Path(src)
    dest_p = Path(dest)
    dest_p.parent.mkdir(parents=True, exist_ok=True)
    scale = f"scale='min({max_width},iw)':-2"
    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(src_p),
        "-vf",
        scale,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        str(crf),
        "-maxrate",
        "3M",
        "-bufsize",
        "6M",
        "-g",
        "60",
        "-movflags",
        "+faststart",
        "-an",
        str(dest_p),
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=3600)
        if proc.returncode != 0 or not dest_p.is_file() or dest_p.stat().st_size < 1024:
            print(f"preview encode failed: {proc.stderr[-400:]}", flush=True)
            return None
        return dest_p
    except Exception as exc:  # noqa: BLE001
        print(f"preview encode error: {exc}", flush=True)
        return None


def extract_thumbnail_jpg(src: str | Path, dest: str | Path, *, at_s: float = 1.0) -> Path | None:
    ffmpeg = _ffmpeg_bin()
    if not ffmpeg:
        return None
    dest_p = Path(dest)
    dest_p.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        ffmpeg,
        "-y",
        "-ss",
        str(max(0.0, at_s)),
        "-i",
        str(src),
        "-frames:v",
        "1",
        "-q:v",
        "4",
        str(dest_p),
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        if proc.returncode == 0 and dest_p.is_file() and dest_p.stat().st_size > 100:
            return dest_p
    except Exception as exc:  # noqa: BLE001
        print(f"thumbnail extract error: {exc}", flush=True)
    return None
