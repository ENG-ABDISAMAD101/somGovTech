# Build a closer fixed-camera CCTV clip:
#   concat sources → optional stabilize → slow 0.5x (setpts+minterpolate) → grade → final mp4
#
# Usage:
#   .\build_clip.ps1 -CameraId cam-km4 -Sources @("staging\clip_a.mp4","staging\clip_b.mp4") -Speed 0.5
param(
  [string]$CameraId = "cam-km4",
  [string[]]$Sources = @(),
  [double]$Speed = 0.5,          # 0.5 .. 0.6
  [double]$TargetSeconds = 210,  # ~3.5 min final
  [switch]$Stabilize
)

$ErrorActionPreference = "Stop"
if ($Speed -lt 0.5 -or $Speed -gt 0.6) { throw "Speed must be between 0.5 and 0.6" }

$Root = Resolve-Path (Join-Path $PSScriptRoot "..\..\..")
$Cctv = Join-Path $Root "apps\web\public\cctv"
$Stage = Join-Path $Root "apps\cctv\staging"
$Work = Join-Path $Root "apps\cctv\work\$CameraId"
New-Item -ItemType Directory -Force -Path $Cctv, $Work | Out-Null

$Ffmpeg = if (Test-Path "D:\ffmpeg\ffmpeg.exe") { "D:\ffmpeg\ffmpeg.exe" } else { "ffmpeg" }
$Ffprobe = if (Test-Path "D:\ffmpeg\ffprobe.exe") { "D:\ffmpeg\ffprobe.exe" } else { "ffprobe" }

$Labels = @{
  "cam-km4" = "CAM-KM4 - KM4 North"
  "cam-km5" = "CAM-KM5 - KM5 Junction"
  "cam-bakara" = "CAM-BAKARA - Bakara"
  "cam-maka" = "CAM-MAKA - Maka al Mukarama"
}
$label = if ($Labels.ContainsKey($CameraId)) { $Labels[$CameraId] } else { $CameraId.ToUpperInvariant() }
$fontPath = "C\\:/Windows/Fonts/arial.ttf"

function Get-Duration([string]$path) {
  $out = & $Ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 $path 2>$null
  if (-not $out) {
    # fallback via python/opencv if ffprobe crashes
    $py = @"
import cv2
c=cv2.VideoCapture(r'$($path.Replace("'","''"))')
fps=c.get(5) or 25
n=c.get(7) or 0
print(n/fps if fps else 0)
c.release()
"@
    return [double](python -c $py)
  }
  return [double]$out
}

if ($Sources.Count -eq 0) {
  # Prefer operator raw, else staging clips
  $op = Join-Path $Cctv "${CameraId}_raw.mp4"
  if (Test-Path $op) {
    $Sources = @($op)
  } else {
    $Sources = Get-ChildItem $Stage -Filter "clip_*.mp4" | Sort-Object Name | ForEach-Object { $_.FullName }
  }
}
if ($Sources.Count -eq 0) { throw "No source clips found" }

# Resolve relative paths
$Sources = $Sources | ForEach-Object {
  if (Test-Path $_) { (Resolve-Path $_).Path }
  elseif (Test-Path (Join-Path $Stage $_)) { (Resolve-Path (Join-Path $Stage $_)).Path }
  elseif (Test-Path (Join-Path $Root $_)) { (Resolve-Path (Join-Path $Root $_)).Path }
  else { throw "Missing source $_" }
}

Write-Host "Sources ($($Sources.Count)):"
$Sources | ForEach-Object { Write-Host "  $_  ($([math]::Round((Get-Duration $_),1))s)" }

# Need source_len such that source_len / Speed ≈ TargetSeconds
$needSource = $TargetSeconds * $Speed
Write-Host "Need ~$([math]::Round($needSource,1))s of source for ${TargetSeconds}s @ ${Speed}x"

# Build concat list by looping sources until enough duration
$listFile = Join-Path $Work "concat.txt"
$acc = 0.0
$lines = New-Object System.Collections.Generic.List[string]
while ($acc -lt $needSource) {
  foreach ($s in $Sources) {
    $d = Get-Duration $s
    if ($d -le 0) { continue }
    $escaped = ($s -replace '\\', '/')
    $lines.Add("file '$escaped'")
    $acc += $d
    if ($acc -ge $needSource) { break }
  }
  if ($Sources.Count -eq 0) { break }
}
$lines | Set-Content -Path $listFile -Encoding ascii
Write-Host "Concat list covers ~$([math]::Round($acc,1))s → $($listFile)"

$concatOut = Join-Path $Work "concat.mp4"
& $Ffmpeg -y -f concat -safe 0 -i $listFile -c copy $concatOut
if ($LASTEXITCODE -ne 0) {
  # re-encode concat if copy fails (mixed codecs)
  & $Ffmpeg -y -f concat -safe 0 -i $listFile -c:v libx264 -pix_fmt yuv420p -r 25 -an $concatOut
  if ($LASTEXITCODE -ne 0) { throw "concat failed" }
}

$current = $concatOut

if ($Stabilize) {
  Write-Host "Stabilizing (vidstab)…"
  $trf = Join-Path $Work "transforms.trf"
  $stab = Join-Path $Work "stable.mp4"
  & $Ffmpeg -y -i $current -vf "vidstabdetect=shakiness=5:accuracy=15:result=$trf" -f null -
  & $Ffmpeg -y -i $current -vf "vidstabtransform=input=$trf:smoothing=20:crop=black" -c:v libx264 -pix_fmt yuv420p -an $stab
  if ($LASTEXITCODE -eq 0) { $current = $stab } else { Write-Host "WARN: vidstab unavailable — continuing without stabilize" }
}

# Scale to 1280x720 first (never upscale tiny sources — only downscale HD)
$scaled = Join-Path $Work "scaled.mp4"
Write-Host "Scaling to 1280x720…"
& $Ffmpeg -y -i $current `
  -vf "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:black,fps=25" `
  -c:v libx264 -pix_fmt yuv420p -crf 18 -an $scaled
if ($LASTEXITCODE -ne 0) { throw "scale failed" }
$current = $scaled

# Slow: setpts = 1/Speed. Prefer minterpolate for smoothness; fall back to fps blend on CPU.
$pts = [math]::Round(1.0 / $Speed, 4)
$slow = Join-Path $Work "slow.mp4"
Write-Host "Slowing to ${Speed}x (setpts=${pts}*PTS)…"
& $Ffmpeg -y -i $current `
  -vf "setpts=${pts}*PTS,minterpolate=fps=25:mi_mode=blend" `
  -c:v libx264 -pix_fmt yuv420p -crf 20 -an $slow
if ($LASTEXITCODE -ne 0) {
  Write-Host "minterpolate blend failed — fps resample fallback"
  & $Ffmpeg -y -i $current -vf "setpts=${pts}*PTS,fps=25" -c:v libx264 -pix_fmt yuv420p -crf 20 -an $slow
  if ($LASTEXITCODE -ne 0) { throw "slow failed" }
}

# Trim to target length
$trimmed = Join-Path $Work "trimmed.mp4"
& $Ffmpeg -y -i $slow -t $TargetSeconds -c copy $trimmed
if ($LASTEXITCODE -ne 0) {
  & $Ffmpeg -y -i $slow -t $TargetSeconds -c:v libx264 -pix_fmt yuv420p -an $trimmed
}
$current = $trimmed

# Save as operator-facing raw (the processed source before burn-in) optional
$rawOut = Join-Path $Cctv "${CameraId}_raw.mp4"
Copy-Item $current $rawOut -Force

# CCTV grade (same look as before)
$final = Join-Path $Cctv "$CameraId.mp4"
$safeLabel = ($label -replace "[|']", "-").Trim()
$vf = "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:black,fps=25,eq=contrast=0.88:brightness=0.02:saturation=1.05:gamma_r=1.05:gamma_g=1.02:gamma_b=0.98,noise=alls=6:allf=t,vignette=PI/5,lenscorrection=k1=-0.018:k2=-0.008,drawbox=x=0:y=0:w=1280:h=720:color=black@1:t=8,drawtext=fontfile=${fontPath}:text=${safeLabel}:x=28:y=22:fontsize=20:fontcolor=white:box=1:boxcolor=black@0.45,drawtext=fontfile=${fontPath}:text=%{localtime}:x=28:y=52:fontsize=16:fontcolor=white:box=1:boxcolor=black@0.45,drawbox=x=14:y=26:w=10:h=10:color=red@1:t=fill"

Write-Host "Grading → $final"
& $Ffmpeg -y -i $current -vf $vf -c:v libx264 -pix_fmt yuv420p -crf 20 -movflags +faststart -an $final
if ($LASTEXITCODE -ne 0) { throw "grade failed" }

$dur = Get-Duration $final
$meta = @{
  camera_id = $CameraId
  speed = $Speed
  target_seconds = $TargetSeconds
  final_seconds = [math]::Round($dur, 2)
  sources = $Sources
  final_mp4 = $final
}
$meta | ConvertTo-Json | Set-Content (Join-Path $Work "build_report.json")
Write-Host "DONE $CameraId length=$([math]::Round($dur,1))s speed=$Speed"
Write-Host ($meta | ConvertTo-Json -Compress)
