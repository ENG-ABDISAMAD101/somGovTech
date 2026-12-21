# Wait for extract, launch Low off-screen CARLA, run 10-vehicle FPS test
$log = "D:\CARLA\lowspec_run.log"
function L($m) { "$(Get-Date -Format o) $m" | Tee-Object -FilePath $log -Append }

L "waiting for tar/extract to finish..."
while (Get-Process tar -ErrorAction SilentlyContinue) { Start-Sleep 20 }
while (Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -match 'extract.ps1' }) {
  Start-Sleep 10
}
L "extract finished"

$root = "D:\CARLA\WindowsNoEditor"
if (-not (Test-Path "$root\CarlaUE4.exe")) {
  L "FAIL no CarlaUE4.exe"
  exit 1
}
L "Engine=$(Test-Path $root\Engine) PythonAPI=$(Test-Path $root\PythonAPI)"

# Install egg if present
$py = "d:\govtech\apps\carla-cctv\.venv310\Scripts\python.exe"
$egg = Get-ChildItem "$root\PythonAPI\carla\dist" -Filter "*py3.10*.egg" -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $egg) { $egg = Get-ChildItem "$root\PythonAPI\carla\dist" -Filter "*.egg" -ErrorAction SilentlyContinue | Select-Object -First 1 }
if ($egg) {
  L "pip install $($egg.Name)"
  & $py -m pip install "$($egg.FullName)" 2>&1 | Tee-Object -FilePath $log -Append
} else {
  L "WARN no egg yet"
}

Get-Process CarlaUE4 -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
L "launching CarlaUE4 Low 640x360 RenderOffScreen"
$proc = Start-Process -FilePath "$root\CarlaUE4.exe" -ArgumentList @(
  "-quality-level=Low","-ResX=640","-ResY=360","-RenderOffScreen","-carla-rpc-port=2000"
) -WorkingDirectory $root -PassThru
L "pid=$($proc.Id)"

$up = $false
for ($i = 0; $i -lt 72; $i++) {
  Start-Sleep 5
  if (Get-NetTCPConnection -LocalPort 2000 -State Listen -ErrorAction SilentlyContinue) {
    L "port 2000 LISTEN after $($i*5)s"
    $up = $true
    break
  }
  if ($proc.HasExited) {
    L "CarlaUE4 exited early code=$($proc.ExitCode)"
    break
  }
}
if (-not $up) {
  @{ ok=$false; started=$false; error="port 2000 never listened; process_exited=$($proc.HasExited)" } |
    ConvertTo-Json | Set-Content "D:\CARLA\lowspec_result.json"
  L "FAIL — writing lowspec_result.json"
  # Save last log lines
  $lf = Get-ChildItem "$root\CarlaUE4\Saved\Logs" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($lf) { Get-Content $lf.FullName -Tail 60 | Tee-Object -FilePath $log -Append }
  exit 2
}

L "running lowspec_test.py (10 vehicles, ~20s)"
& $py "d:\govtech\apps\carla-cctv\scripts\lowspec_test.py" 2>&1 | Tee-Object -FilePath $log -Append
L "done — see D:\CARLA\lowspec_result.json"

# Leave CARLA running only if test asked; kill to free iGPU
Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
L "stopped CarlaUE4 after test"
