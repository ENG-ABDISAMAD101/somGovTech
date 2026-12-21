# SOMGOV Camera Vision / Traffic — performance report

Measured on Windows CPU-only: **Intel Core i7-8665U @ 1.90GHz**, 16 Dec 2026.  
Scene: **sayid / Sayidka** (`vscn-f9cc4af9-743a-49d9-8bcf-288e0fbe8106`), 36.833s @ 30fps, 1920×1080, ~54.3 MiB MP4.

Numbers below are from real job `report.json` / curl timings. Nothing fabricated.

## A. AI worker (before → after)

| Metric | Before (full-frame torch) | After (sample 3 FPS + ONNX) |
| --- | ---: | ---: |
| Total processing time | **2920.71 s** (~48.7 min) | **2588.59 s** (~43.1 min) |
| Frames decoded | 1105 | 1105 |
| Frames with YOLO | ~1105 | **111** |
| AI frames / s (wall) | ~0.38 | **0.043** (OCR-bound) |
| Detect tracks | 129 | 35 |
| Tracks with a plate string | 3 | 2 |
| Plate success rate | 0.0233 | 0.0571 |
| Backend | torch `yolo11n.pt` | **onnx** `yolo11n.onnx` @ imgsz 512 |
| Peak RSS (psutil) | n/a | not recorded this run (`0` — fixed in code for next runs) |

### Time breakdown (after)

| Stage | Seconds | Share |
| --- | ---: | ---: |
| Decode | 13.5 | 0.5% |
| YOLO infer (ONNX Runtime CPU) | 14.0 | 0.5% |
| OCR (EasyOCR) | **2367.0** | **91.4%** |
| Other (I/O, smoothing, encode) | ~194 | ~7.5% |

**Finding:** Frame sampling + ONNX made detection nearly free on this CPU. **EasyOCR still dominates wall time.** A follow-up pass further reduces OCR cadence (every ~2s, 1 crop/box); re-measure after that job completes.

### Inference backend evaluation

| Backend | Result on this machine |
| --- | --- |
| OpenVINO | Not installed (`import openvino` failed). Ultralytics tip recommends it for Intel. |
| ONNX Runtime | **Used.** Export `yolo11n.onnx` (10.2 MB), `CPUExecutionProvider`, model cached under `apps/vision-worker/.model-cache/`. |
| Torch | Fallback if ONNX export/load fails. |

### Sampling trade-off (honest)

- **3 FPS sample** (stride 10 on 30 FPS) keeps ByteTrack IDs across sampled frames (`persist=True`).
- Track count dropped **129 → 35** (short / edge tracks often disappear between samples).
- Plate strings this run: `TMGR801`, `U2J08` — **neither matched the live registry** (BLUE). Prior full-frame run had 3 OCR strings; registered plates `AI-5370` / `M7A937` were **not** confirmed in this optimized artifact. Do not claim OCR accuracy improved.

### Progress / recovery

- Checkpoints every ~20s wall time under `apps/vision-worker/.checkpoints/`.
- Progress messages include frame index and sample FPS; percentage = `frame / total`.
- Checkpoint is cleared only after successful `complete` (not before preview upload).

### Preview artifact

- FFmpeg via `imageio-ffmpeg`: `preview.mp4` **1,848,145 bytes** (~1.8 MiB), H.264 + `faststart`.

---

## B. Traffic video streaming

### Before

- UI downloaded the **entire** original via `fetch` → `Blob` → `URL.createObjectURL`.
- Measured full GET of original: **TTFB 24.7 s**, **total 162.8 s**, **56,960,309 bytes**.

### After

- Native `<video src>` with `?access_token=` JWT (same pattern as `/ws`).
- API: `Accept-Ranges: bytes`, **HTTP 206** + `Content-Range` via `storage.openRange` (local `createReadStream` / S3 `Range`).
- Prefers `which=playback` → preview when present, else original.
- Canvas overlays still use `requestVideoFrameCallback`; React `onTime` throttled to ~8 Hz.

### Measured Range timings (curl)

| Request | HTTP | TTFB | Total | Bytes |
| --- | ---: | ---: | ---: | ---: |
| `Range: bytes=0-65535` original | **206** | 3.67 s | 4.19 s | 65,536 |
| `Range: bytes=0-1048575` original (warm) | **206** | 10.75 s | 14.75 s | 1,048,576 |
| `Range: bytes=28000000-29000000` (seek) | **206** | 7.49 s | 10.36 s | 1,000,001 |
| `Range: bytes=0-65535` **preview** playback | **206** | **2.01 s** | 2.05 s | 65,536 |

Seek without full download is supported (206 mid-file). TTFB variance is dominated by S3/R2; preview cuts payload ~30× vs original.

---

## C. Dashboard fields

Traffic sidebar **Playback perf** shows first-frame / can-play / last-seek (browser) and, when present on tracks/report, AI FPS / process time / peak RSS from the worker `perf` object.

Worker writes `perf` into `report.json` and scene document on complete.

---

## D. Config knobs

`analysisSettings` / env:

- `sampleFps` (default **3**, env `VISION_SAMPLE_FPS`)
- `imgsz` (default **512**, env `VISION_IMGSZ`)
- `inferenceBackend` (`auto` \| `onnx` \| `openvino` \| `torch`, env `VISION_INFERENCE_BACKEND`)
- `vehicleModel` (default `yolo11n`)

---

## What still hurts

1. **EasyOCR on CPU** (~91% of optimized runtime). Next wins: fewer OCR waves (already tightened in code), PaddleOCR if installable, or GPU.
2. **S3 media TTFB** for first byte; local object-store cache after first worker download helps re-analysis.
3. **Sampling vs plate recall** — verify registered plates manually after each settings change; keep BLUE when unmatched.
