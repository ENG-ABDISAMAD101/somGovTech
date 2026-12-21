# SOMGOV Vision Worker

Offline CPU analysis worker for Camera Vision scenes.

## Hardware

Designed for Intel Core i7-class CPUs without NVIDIA CUDA. CUDA is used only when PyTorch reports it available.

## Setup (Windows)

```powershell
cd apps\vision-worker
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
.\scripts\install.ps1
```

## Run

```powershell
$env:SOMGOV_API_URL = "http://localhost:4000"
$env:CV_INGEST_TOKEN = "dev-cv-ingest-token"
$env:VISION_OBJECT_STORE = "..\..\data\object-store"   # optional local R2 fallback
python -m vision_worker
```

## Job contract

1. `POST /vision/worker/claim` with `x-cv-token`
2. Read `videos/{sceneId}/original.*` from object store or API
3. Detect → track → plate OCR → smooth → write keys
4. `POST /vision/worker/jobs/:id/complete` or `/fail`

Never invents plate text or tax status. Overlay tax colors are applied by the API/UI.
