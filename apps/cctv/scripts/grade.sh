#!/usr/bin/env bash
# CCTV / film look grade — ffmpeg only (no 3D re-render).
#
# Usage:
#   ./grade.sh cam-km4
#   ./grade.sh --all
#
# Reads:  apps/web/public/cctv/<id>_raw.mp4
# Writes: apps/web/public/cctv/<id>.mp4
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CCTV="$ROOT/web/public/cctv"
FFMPEG="${FFMPEG:-ffmpeg}"

grade_one() {
  local id="$1"
  local raw="$CCTV/${id}_raw.mp4"
  local out="$CCTV/${id}.mp4"
  local label
  case "$id" in
    cam-km4) label="CAM-KM4 | KM4 North" ;;
    cam-km5) label="CAM-KM5 | KM5 Junction" ;;
    cam-bakara) label="CAM-BAKARA | Bakara Approach" ;;
    cam-maka) label="CAM-MAKA | Maka al Mukarama" ;;
    *) label="$(echo "$id" | tr '[:lower:]' '[:upper:]')" ;;
  esac

  if [[ ! -f "$raw" ]]; then
    echo "SKIP $id — missing $raw"
    return 1
  fi

  echo "Grading $id → $out"
  # scale 1280x720, 25fps, warm+lower contrast, grain, vignette, mild barrel,
  # thin black border, burn-in camera ID / timestamp / REC dot
  local FONT="${DRAWTEXT_FONT:-/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf}"
  if [[ ! -f "$FONT" ]]; then FONT="/Windows/Fonts/arial.ttf"; fi
  if [[ ! -f "$FONT" ]]; then FONT="C:/Windows/Fonts/arial.ttf"; fi

  "$FFMPEG" -y -i "$raw" \
    -vf "\
scale=1280:720:force_original_aspect_ratio=decrease,\
pad=1280:720:(ow-iw)/2:(oh-ih)/2:black,\
fps=25,\
eq=contrast=0.88:brightness=0.02:saturation=1.05:gamma_r=1.05:gamma_g=1.02:gamma_b=0.98,\
noise=alls=6:allf=t,\
vignette=PI/5,\
lenscorrection=k1=-0.018:k2=-0.008,\
drawbox=x=0:y=0:w=1280:h=720:color=black@1:t=8,\
drawtext=fontfile=${FONT}:text='${label}':x=28:y=22:fontsize=20:fontcolor=white:box=1:boxcolor=black@0.45,\
drawtext=fontfile=${FONT}:text='%{localtime}':x=28:y=52:fontsize=16:fontcolor=white:box=1:boxcolor=black@0.45,\
drawbox=x=14:y=26:w=10:h=10:color=red@1:t=fill\
" \
    -c:v libx264 -pix_fmt yuv420p -crf 20 -movflags +faststart \
    -an \
    "$out"

  echo "OK $out ($(wc -c < "$out") bytes)"
}

if [[ "${1:-}" == "--all" ]]; then
  for id in cam-km4 cam-km5 cam-bakara cam-maka; do
    grade_one "$id" || true
  done
elif [[ -n "${1:-}" ]]; then
  grade_one "$1"
else
  echo "Usage: $0 <camera_id>|--all"
  exit 2
fi
