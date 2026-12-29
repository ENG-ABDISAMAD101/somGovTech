# SOMGOV CARLA CCTV (Unreal RGB only)

The `/traffic` page **never** draws a city. The only picture is an Unreal/CARLA
`sensor.camera.rgb` MJPEG stream. If CARLA is down, the UI shows **CARLA offline**.

## Architecture

```
CarlaUE4.exe (Town10HD_Opt, Epic)
  → Python carla_cctv (:5000)
      /stream/<camera_id>   MJPEG
      /detections  /ws      YOLO+ByteTrack+OCR (+ CARLA GT boxes)
  → Next.js /traffic   <img> + <canvas> overlays
```

## Remote GPU (recommended)

Intel iGPUs cannot run CARLA well. Prefer a cloud NVIDIA T4+:

→ see **[CLOUD_GPU.md](./CLOUD_GPU.md)**  
Set `CARLA_HOST` on the bridge and `NEXT_PUBLIC_BRIDGE_URL` / `BRIDGE_URL` on the web app.

## Windows setup (CARLA 0.9.15 + Python 3.10)

1. Download  
   https://carla-releases.s3.us-east-005.backblazeb2.com/Windows/CARLA_0.9.15.zip  
   Extract to `D:\CARLA\CARLA_0.9.15\` (must contain `WindowsNoEditor\CarlaUE4.exe`).

2. Optional maps (Town10HD):  
   https://carla-releases.s3.us-east-005.backblazeb2.com/Windows/AdditionalMaps_0.9.15.zip  
   Place zip next to CARLA and run the package installer / extract into `WindowsNoEditor`.

3. Python 3.10 (required for 0.9.15 wheel/egg):
   ```bat
   winget install Python.Python.3.10
   cd d:\govtech\apps\carla-cctv
   scripts\setup_py310.bat
   ```

4. Start order:
   ```bat
   scripts\start_carla.bat
   scripts\start_cctv_bridge.bat
   :: other terminal
   cd d:\govtech
   pnpm --filter @somgov/api start
   pnpm --filter @somgov/web dev
   ```

5. Open http://localhost:3000/traffic

## Build / acceptance order

| Step | Check |
|---|---|
| (a) Camera | CARLA window + http://localhost:5000/stream shows Unreal road (not slate) |
| (b) Traffic | 60 TM vehicles, no pile-ups, lights respected |
| (c) Detect | `/detections` has stable `track_id` |
| (d) Plates | OCR text when rear plate readable |
| (e) Dashboard | `/traffic` img + green/red/yellow boxes locked on cars |

## Weather

`POST http://localhost:5000/weather/sunny|dusk|night|rain`  
or use the weather dropdown on `/traffic`.

## Honest limits

- Mogadishu map is **not** in stock CARLA → Town10HD_Opt / Town03.
- Bajaj/tuk-tuk assets are **not** in CARLA.
- Feed label is always **`simulated`** (CARLA), never fake `live`.
