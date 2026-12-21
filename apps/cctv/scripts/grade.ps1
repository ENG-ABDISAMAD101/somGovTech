# CCTV / film look grade — ffmpeg only (Windows).
# Usage: .\grade.ps1 cam-km4   |   .\grade.ps1 -All
param(
  [string]$CameraId = "",
  [switch]$All
)

$ErrorActionPreference = "Stop"
$Root = Resolve-Path (Join-Path $PSScriptRoot "..\..\..")
$Cctv = Join-Path $Root "apps\web\public\cctv"
$Ffmpeg = if (Test-Path "D:\ffmpeg\ffmpeg.exe") { "D:\ffmpeg\ffmpeg.exe" } elseif (Get-Command ffmpeg -ErrorAction SilentlyContinue) { "ffmpeg" } else { throw "ffmpeg not found" }

$Labels = @{
  "cam-km4" = "CAM-KM4 | KM4 North"
  "cam-km5" = "CAM-KM5 | KM5 Junction"
  "cam-bakara" = "CAM-BAKARA | Bakara Approach"
  "cam-maka" = "CAM-MAKA | Maka al Mukarama"
}

function Grade-One([string]$Id) {
  $raw = Join-Path $Cctv "${Id}_raw.mp4"
  $out = Join-Path $Cctv "$Id.mp4"
  if (-not (Test-Path $raw)) {
    Write-Host "SKIP $Id — missing $raw"
    return $false
  }
  $label = if ($Labels.ContainsKey($Id)) { $Labels[$Id] } else { $Id.ToUpperInvariant() }
  Write-Host "Grading $Id → $out"

  $fontPath = if (Test-Path "C:\Windows\Fonts\arial.ttf") { "C\\:/Windows/Fonts/arial.ttf" } else { "C\\:/Windows/Fonts/segoeui.ttf" }
  $safeLabel = ($label -replace "[|']", "-").Trim()
  $vf = "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:black,fps=25,eq=contrast=0.88:brightness=0.02:saturation=1.05:gamma_r=1.05:gamma_g=1.02:gamma_b=0.98,noise=alls=6:allf=t,vignette=PI/5,lenscorrection=k1=-0.018:k2=-0.008,drawbox=x=0:y=0:w=1280:h=720:color=black@1:t=8,drawtext=fontfile=${fontPath}:text=${safeLabel}:x=28:y=22:fontsize=20:fontcolor=white:box=1:boxcolor=black@0.45,drawtext=fontfile=${fontPath}:text=%{localtime}:x=28:y=52:fontsize=16:fontcolor=white:box=1:boxcolor=black@0.45,drawbox=x=14:y=26:w=10:h=10:color=red@1:t=fill"

  $args = @(
    "-y", "-i", $raw,
    "-vf", $vf,
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20",
    "-movflags", "+faststart", "-an", $out
  )
  & $Ffmpeg @args
  if ($LASTEXITCODE -ne 0) { throw "ffmpeg failed for $Id" }
  Write-Host "OK $out ($((Get-Item $out).Length) bytes)"
  return $true
}

$ids = if ($All) { @("cam-km4", "cam-km5", "cam-bakara", "cam-maka") } elseif ($CameraId) { @($CameraId) } else { throw "Usage: .\grade.ps1 cam-km4  or  .\grade.ps1 -All" }
foreach ($id in $ids) { Grade-One $id | Out-Null }
