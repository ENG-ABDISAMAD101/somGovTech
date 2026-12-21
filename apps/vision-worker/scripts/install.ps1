# Windows setup for SOMGOV vision worker (CPU)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot\..
if (-not (Test-Path .venv)) {
  python -m venv .venv
}
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements.txt
Write-Host "Downloading YOLO11n weights (first run may also fetch via ultralytics)..."
python -c "from ultralytics import YOLO; YOLO('yolo11n.pt'); print('model ok')"
Write-Host "Done. Activate with: .\.venv\Scripts\Activate.ps1"
Write-Host "Run: python -m vision_worker"
