# Blender CCTV (CPU Cycles)

Recorded Mogadishu-style street clips for `/traffic`. No CARLA. No Three.js city.

## Prerequisites

- Blender 3.6 LTS at `D:\Blender\blender-3.6.23-windows-x64\`
- ffmpeg on PATH
- Python 3.10+ with Pillow / ultralytics / easyocr (detection step)

## Step 0 — verify Blender

```powershell
D:\Blender\blender-3.6.23-windows-x64\blender.exe -b --python-expr "print('ok')"
```

## Assets

See [ASSETS.md](ASSETS.md). Generate plates:

```powershell
pip install Pillow
python apps/blender-cctv/scripts/make_plates.py
```

## Step 4 — test frame (wait for approval)

```powershell
D:\Blender\blender-3.6.23-windows-x64\blender.exe -b `
  --python apps/blender-cctv/scripts/generate_scene.py -- `
  --mode test_frame --camera cam-km4
```

Output: `apps/blender-cctv/out/test_frame.png` + `test_frame_report.json`

## Full clip (after approval)

```powershell
D:\Blender\blender-3.6.23-windows-x64\blender.exe -b `
  --python apps/blender-cctv/scripts/generate_scene.py -- `
  --mode clip --camera cam-km4 --seconds 20
```

MP4 → `apps/web/public/cctv/cam-km4.mp4`

## Detection

```powershell
python apps/blender-cctv/scripts/detect.py --camera cam-km4
```
