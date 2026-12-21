"""Encode PNG sequence -> 1280x720 @ 25fps H.264 with REC overlay.

  python apps/blender-cctv/scripts/encode_clip.py --camera cam-km4
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "out"
WEB = ROOT.parent / "web" / "public" / "cctv"

FFMPEG_CANDIDATES = [
    Path(r"D:\ffmpeg\ffmpeg.exe"),
    Path(shutil.which("ffmpeg") or ""),
]


def find_ffmpeg() -> Path:
    for p in FFMPEG_CANDIDATES:
        if p and p.is_file():
            return p
    # nested extract
    nested = list(Path(r"D:\ffmpeg").rglob("ffmpeg.exe")) if Path(r"D:\ffmpeg").is_dir() else []
    if nested:
        return nested[0]
    raise SystemExit("ffmpeg not found — install to D:\\ffmpeg\\ffmpeg.exe")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--camera", default="cam-km4")
    ap.add_argument("--label", default="CAM-KM4 | KM4 North")
    args = ap.parse_args()

    frames = OUT / args.camera / "frames"
    if not frames.is_dir():
        raise SystemExit(f"missing frames dir {frames}")
    n = len(list(frames.glob("frame_*.png")))
    if n < 120:
        print(f"WARN: only {n}/120 frames present")

    ff = find_ffmpeg()
    WEB.mkdir(parents=True, exist_ok=True)
    mp4 = WEB / f"{args.camera}.mp4"
    pattern = str(frames / "frame_%04d.png")

    # 12 fps in -> scale 1280x720 -> minterpolate to 25fps (fallback: fps=25 blend)
    vf_primary = (
        "scale=1280:720:flags=lanczos,"
        "minterpolate=fps=25:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1,"
        f"drawtext=text='{args.label}':x=24:y=24:fontsize=22:fontcolor=white:box=1:boxcolor=black@0.45,"
        "drawtext=text='%{localtime}':x=24:y=56:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.45,"
        "drawbox=x=12:y=28:w=10:h=10:color=red@1:t=fill"
    )
    vf_fallback = (
        "scale=1280:720:flags=lanczos,fps=25,"
        f"drawtext=text='{args.label}':x=24:y=24:fontsize=22:fontcolor=white:box=1:boxcolor=black@0.45,"
        "drawtext=text='%{localtime}':x=24:y=56:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.45,"
        "drawbox=x=12:y=28:w=10:h=10:color=red@1:t=fill"
    )

    cmd = [
        str(ff),
        "-y",
        "-framerate",
        "12",
        "-i",
        pattern,
        "-vf",
        vf_primary,
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "20",
        "-movflags",
        "+faststart",
        str(mp4),
    ]
    print("Running:", " ".join(cmd))
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        print("minterpolate failed; falling back to fps=25 blend")
        print(r.stderr[-2000:] if r.stderr else "")
        cmd[cmd.index("-vf") + 1] = vf_fallback
        r2 = subprocess.run(cmd, capture_output=True, text=True)
        if r2.returncode != 0:
            print(r2.stderr[-2000:])
            raise SystemExit(r2.returncode)

    # Copy ground truth beside web asset
    gt_src = OUT / args.camera / "ground_truth.json"
    if gt_src.is_file():
        dest = WEB / f"{args.camera}_ground_truth.json"
        if dest.resolve() != gt_src.resolve():
            shutil.copy2(gt_src, dest)

    meta = {"mp4": str(mp4), "frames": n, "ffmpeg": str(ff), "size_bytes": mp4.stat().st_size}
    (OUT / args.camera / "encode_report.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print(json.dumps(meta, indent=2))


if __name__ == "__main__":
    main()
