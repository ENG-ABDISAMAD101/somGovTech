# Complete BITS downloads then extract CARLA + maps
$ErrorActionPreference = "Continue"
$dest = "D:\CARLA"
$zip = Join-Path $dest "CARLA_0.9.15.zip"
$maps = Join-Path $dest "AdditionalMaps_0.9.15.zip"
$out = Join-Path $dest "CARLA_0.9.15"

function Complete-CarlaJobs {
  Get-BitsTransfer | Where-Object { $_.DisplayName -match "CARLA" } | ForEach-Object {
    while ($_.JobState -eq "Transferring" -or $_.JobState -eq "Connecting" -or $_.JobState -eq "Queued") {
      $pct = if ($_.BytesTotal -gt 0 -and $_.BytesTotal -lt [uint64]::MaxValue / 2) {
        [math]::Round(100.0 * $_.BytesTransferred / $_.BytesTotal, 1)
      } else { 0 }
      Write-Host "$(Get-Date -Format HH:mm:ss) $($_.DisplayName) $pct% ($([math]::Round($_.BytesTransferred/1GB,2)) GB)"
      Start-Sleep -Seconds 30
      $_ = Get-BitsTransfer -Id $_.JobId
    }
    if ($_.JobState -eq "Transferred") {
      Complete-BitsTransfer -BitsJob $_
      Write-Host "Completed $($_.DisplayName)"
    } elseif ($_.JobState -eq "Error") {
      Write-Host "BITS error $($_.DisplayName): $($_.ErrorDescription)"
    }
  }
}

Complete-CarlaJobs

if (-not (Test-Path $zip) -or (Get-Item $zip).Length -lt 1GB) {
  Write-Host "CARLA zip missing or incomplete"
  exit 1
}

Write-Host "Extracting CARLA to $out (this takes several minutes)..."
New-Item -ItemType Directory -Force -Path $out | Out-Null
# Prefer tar (Windows 10+) for zip
tar -xf $zip -C $out
if (-not (Test-Path (Join-Path $out "WindowsNoEditor\CarlaUE4.exe"))) {
  # Sometimes zip root IS WindowsNoEditor
  if (Test-Path (Join-Path $out "CarlaUE4.exe")) {
    New-Item -ItemType Directory -Force -Path (Join-Path $out "WindowsNoEditor") | Out-Null
  } else {
    Expand-Archive -Path $zip -DestinationPath $out -Force
  }
}

# Find CarlaUE4.exe
$exe = Get-ChildItem $dest -Recurse -Filter CarlaUE4.exe -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $exe) {
  Write-Host "CarlaUE4.exe not found after extract"
  exit 2
}
Write-Host "Found $($exe.FullName)"

if ((Test-Path $maps) -and (Get-Item $maps).Length -gt 1GB) {
  Write-Host "Extracting additional maps into $($exe.DirectoryName) ..."
  # AdditionalMaps drop Import assets into WindowsNoEditor
  tar -xf $maps -C $exe.DirectoryName
}

# Write env hint
$envFile = "d:\govtech\apps\carla-cctv\.carla_root"
Set-Content $envFile $exe.DirectoryName
Write-Host "CARLA_ROOT=$($exe.DirectoryName)"
Write-Host "DONE extract"
