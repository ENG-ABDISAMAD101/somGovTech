# CARLA 0.9.15 on Kaggle — restore after runtime reset

## API solution (do not use 0.9.16 client)

| Piece | Version |
| --- | --- |
| Server | CARLA **0.9.15** Linux (`CarlaUE4.sh`) |
| Python | **3.10** (Miniconda env `carla310`) |
| Client | `pip install carla==0.9.15` **or** [gezp cp310 wheel](https://github.com/gezp/carla_ros/releases/tag/carla-0.9.15-ubuntu-22.04) |

Kernel Python 3.13 cannot load the 0.9.15 `cp37` egg. Mixing **0.9.16** client with **0.9.15** server causes segfault (−11).

## Vulkan ICD (required on Kaggle)

```json
{
  "file_format_version": "1.0.1",
  "ICD": {
    "library_path": "/usr/local/nvidia/lib64/libEGL_nvidia.so.0",
    "api_version": "1.4.312"
  }
}
```

Save as `/kaggle/working/nvidia-egl-vulkan-icd.json` and export:

```bash
export VK_ICD_FILENAMES=/kaggle/working/nvidia-egl-vulkan-icd.json
export VK_DRIVER_FILES=$VK_ICD_FILENAMES
export LD_LIBRARY_PATH=/usr/local/nvidia/lib64   # required or UE4 exits immediately
```

Also: run as user `carla` (not root — UE4 refuses root). Symlink `libtiff.so.5` → `libtiff.so.6` before importing the cp310 wheel.

## Run

1. GPU session (T4).
2. Upload / open `SOMGOV_CARLA_0915_RESTORE.ipynb` (same folder).
3. Run cells **top → bottom** (Phase 1 → 5). Phase 2 download is ~large; wait for `RPC OPEN` / `PHASE2_OK`.
4. Validate: `SERVER` and `CLIENT` both contain `0.9.15`, map name prints, ≥10 vehicles spawn, frames under `/kaggle/working/carla_frame_*.npy`.

## Launch flags (server)

```text
sudo -u carla env HOME=/home/carla LD_LIBRARY_PATH=/usr/local/nvidia/lib64 \
  VK_ICD_FILENAMES=/kaggle/working/nvidia-egl-vulkan-icd.json \
  VK_DRIVER_FILES=/kaggle/working/nvidia-egl-vulkan-icd.json DISPLAY= \
  ./CarlaUE4.sh -RenderOffScreen -nosound -vulkan -quality-level=Low \
  -carla-rpc-port=2000 -carla-streaming-port=2001
```

Verified on Kaggle T4: RPC `:2000`, client/server `0.9.15`, Town10HD, ≥10 vehicles, RGB frame + GPU util.

## After success (SOMGOV next)

- Map CARLA actor IDs → registry plates in a **sim** DB (not production tax DB).
- CCTV frames → ANPR/OCR only (no ground-truth leak into recognition).
- Tax GREEN / RED; licence yellow separate.

## Phase 4+ pipeline (after RPC OPEN)

```bash
# Package already in repo: apps/carla-cctv/carla_cctv/{plates,anpr_pipeline,tax_verify,bridge_publish}.py
# On Kaggle after unpack to /kaggle/working:
/kaggle/working/miniconda/envs/carla310/bin/python /kaggle/working/phase4_mini.py
```

Local API (reachable URL required from Kaggle — not localhost):

```bash
node apps/api/scripts/seed-carla-sim.mjs
# Bridge:
export SOMGOV_API_URL=https://<public-api>
export CV_INGEST_TOKEN=dev-cv-ingest-token
```

Dashboard: `/carla-cctv` (source always labelled `simulated`).
