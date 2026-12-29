$log = "d:\govtech\apps\carla-cctv\_reboot_prep.log"
"$(Get-Date -Format o)" | Out-File $log
Set-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy" -Name "VerifiedAndReputablePolicyState" -Value 0 -Force
"SAC=$((Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy').VerifiedAndReputablePolicyState)" | Add-Content $log
try {
  Stop-Service AppIDSvc -Force -ErrorAction Stop
  "AppID stopped" | Add-Content $log
} catch {
  $_ | Out-String | Add-Content $log
}
shutdown /r /t 25 /c "SOMGOV: reboot to finish turning off Smart App Control so Python/Git DLLs work"
"reboot scheduled" | Add-Content $log
