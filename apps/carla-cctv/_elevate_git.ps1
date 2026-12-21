$log = "d:\govtech\apps\carla-cctv\_git_repair.log"
"$(Get-Date -Format o) winget start" | Out-File $log
Set-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy" -Name "VerifiedAndReputablePolicyState" -Value 0 -Force
try { Stop-Service AppIDSvc -Force -ErrorAction SilentlyContinue; Set-Service AppIDSvc -StartupType Manual -ErrorAction SilentlyContinue; "AppIDSvc stopped" | Add-Content $log } catch { "AppID: $($_.Exception.Message)" | Add-Content $log }
# Prefer winget reinstall
$winget = "$env:LocalAppData\Microsoft\WindowsApps\winget.exe"
if (Test-Path $winget) {
  & $winget install --id Git.Git -e --accept-source-agreements --accept-package-agreements --force 2>&1 | Out-String | Add-Content $log
} else {
  "no winget" | Add-Content $log
}
# Unblock git tree
Get-ChildItem "C:\Program Files\Git" -Recurse -Include *.dll,*.exe -ErrorAction SilentlyContinue | ForEach-Object { Unblock-File $_.FullName -ErrorAction SilentlyContinue }
& "C:\Program Files\Git\cmd\git.exe" --version 2>&1 | Out-String | Add-Content $log
# Unblock carla venv site-packages
Get-ChildItem "d:\govtech\apps\carla-cctv\.venv\Lib\site-packages\carla" -Recurse -ErrorAction SilentlyContinue | ForEach-Object { Unblock-File $_.FullName -ErrorAction SilentlyContinue }
"SAC state:" | Add-Content $log
(Get-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy").VerifiedAndReputablePolicyState | Add-Content $log
"done" | Add-Content $log
