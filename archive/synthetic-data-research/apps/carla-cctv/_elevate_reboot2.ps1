Set-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy" -Name "VerifiedAndReputablePolicyState" -Value 0 -Force
shutdown /r /t 20 /c "SOMGOV fix: reboot required so Smart App Control OFF takes effect (Python/Git DLLs)"
"reboot re-armed $(Get-Date -Format o)" | Out-File "d:\govtech\apps\carla-cctv\_reboot_prep.log" -Append
