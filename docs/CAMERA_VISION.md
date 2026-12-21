# Camera Vision (SOMGOV)

## What shipped

- **Phase A** — Multipart object storage (R2 or local), `visionScenes` / `visionJobs`, Fastify `/vision/*` APIs, RBAC (`camera:view` / `camera:manage`), tax overlay mapping GRAY→BLUE, integration tests.
- **Phase B** — CPU Python worker (`apps/vision-worker`): YOLO + ByteTrack + OCR + RTS-style smoothing; raw + smoothed tracks; idempotent claim/progress/complete/fail.
- **Phase C** — `/camera-vision` workspace + scene viewer with `requestVideoFrameCallback` overlays (plate text only).
- **Phase D** — `/traffic` rebuilt for READY scenes only (no CARLA/twin/fake map controls).
- **Phase E** — Env docs, R2 CORS notes, Windows install script, optional Colab stub.

## Invariants

- Tax ≠ licence.
- DB unknown tax remains **GRAY**; UI shows **BLUE**.
- Detections never establish a violation.
- Source for uploads is always **recorded**.
- Plates / tax / progress / test results are never invented.

## Real-time CCTV streaming (Traffic)

Offline batch `analyze_video` still writes archival `tracks.json`. **Traffic prefers a streaming session:**

```bash
# Terminal A — API (VISION_STREAM_URL=http://127.0.0.1:8091)
# Terminal B — streaming inference server
cd apps/vision-worker
python -m vision_worker.stream
# Terminal C — optional batch worker for uploads
python -m vision_worker
```

- `POST /vision/sessions` → `GET /vision/sessions/:id/events` (SSE)
- Shared engine: file playback + live capture (`FrameSource`)
- Track lifecycle: ACTIVE → OCCLUDED → LOST → EXPIRED (no ID reuse)
- Measured Sayidka acceptance: `data/validation-sayidka/STREAM_CCTV_REPORT.md`

## Run locally

```bash
pnpm --filter @somgov/api start
pnpm --filter @somgov/web dev
# worker
cd apps/vision-worker
python -m venv .venv && .venv\Scripts\activate
pip install -r requirements.txt
set SOMGOV_API_URL=http://localhost:4000
set CV_INGEST_TOKEN=dev-cv-ingest-token
set VISION_OBJECT_STORE=..\..\data\object-store
python -m vision_worker
```

Sign in as `admin@somgov.so` to upload; `traffic@somgov.so` can view.

## Tests executed (Phase A)

```
pnpm exec tsx --test src/storage.vision.test.ts src/vision.integration.test.ts
# 9 passed (RBAC, multipart local upload, video sniff, tax lookup, job claim)
```
