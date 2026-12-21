# Keep the SOMGOV vision worker alive against the local API.
# Usage: powershell -File apps/vision-worker/start-worker.ps1

$ErrorActionPreference = "Stop"
$workerDir = $PSScriptRoot
$root = (Resolve-Path (Join-Path $workerDir "..\..")).Path
$outDir = Join-Path $root "apps\cctv\out"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

$env:SOMGOV_API_URL = if ($env:SOMGOV_API_URL) { $env:SOMGOV_API_URL } else { "http://localhost:4000" }
$env:CV_INGEST_TOKEN = if ($env:CV_INGEST_TOKEN) { $env:CV_INGEST_TOKEN } else { "dev-cv-ingest-token" }
$env:VISION_OBJECT_STORE = if ($env:VISION_OBJECT_STORE) { $env:VISION_OBJECT_STORE } else { Join-Path $root "data\object-store" }
$env:VISION_WORKER_ID = if ($env:VISION_WORKER_ID) { $env:VISION_WORKER_ID } else { "val-cpu-1" }
$env:VISION_POLL_SEC = if ($env:VISION_POLL_SEC) { $env:VISION_POLL_SEC } else { "2" }
$env:PYTHONUNBUFFERED = "1"

$py = Join-Path $workerDir ".venv\Scripts\python.exe"
if (-not (Test-Path $py)) { throw "Missing venv python at $py" }

Get-CimInstance Win32_Process |
  Where-Object { $_.CommandLine -match 'vision_worker\.worker' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

Start-Sleep -Seconds 1
$log = Join-Path $outDir "worker_live2.log"
$err = Join-Path $outDir "worker_live2.err"
$p = Start-Process -FilePath $py -ArgumentList "-m", "vision_worker.worker" `
  -WorkingDirectory $workerDir -WindowStyle Hidden `
  -RedirectStandardOutput $log -RedirectStandardError $err -PassThru

Write-Host "vision worker started pid=$($p.Id) api=$($env:SOMGOV_API_URL) log=$log"
