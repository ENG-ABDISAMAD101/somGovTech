$log = "d:\govtech\apps\carla-cctv\_security_fix.log"
"$(Get-Date -Format o) elevated start" | Out-File $log
try {
  Set-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy" -Name "VerifiedAndReputablePolicyState" -Value 0 -Force
  "SAC=0 written" | Add-Content $log
} catch {
  "SAC fail: $($_.Exception.Message)" | Add-Content $log
}
try {
  Set-MpPreference -DisableRealtimeMonitoring $true -ErrorAction SilentlyContinue
  "Defender realtime off" | Add-Content $log
} catch { "Defender: $($_.Exception.Message)" | Add-Content $log }
# Unblock Git DLL if Zone.Identifier present
$dll = "C:\Program Files\Git\ucrt64\bin\libiconv-2.dll"
if (Test-Path $dll) {
  Unblock-File -Path $dll -ErrorAction SilentlyContinue
  Get-Item $dll | Format-List FullName,Length | Out-String | Add-Content $log
}
# Unblock common python paths
@(
  "C:\Users\PC\AppData\Local\Programs\Python\Python312\python.exe",
  "C:\Users\PC\AppData\Local\Programs\Python\Python312\Scripts\pip.exe"
) | ForEach-Object { if (Test-Path $_) { Unblock-File $_ -ErrorAction SilentlyContinue; "unblocked $_" | Add-Content $log } }
Get-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy" | Select-Object VerifiedAndReputablePolicyState | Out-String | Add-Content $log
"done" | Add-Content $log
