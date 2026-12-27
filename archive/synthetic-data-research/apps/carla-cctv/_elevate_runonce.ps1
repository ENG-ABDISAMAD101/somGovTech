$bat = "d:\govtech\apps\carla-cctv\_post_reboot_fix.bat"
$runOnce = "HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce"
New-Item -Path $runOnce -Force | Out-Null
Set-ItemProperty -Path $runOnce -Name "SomgovFix" -Value $bat
"RunOnce set to $bat" | Out-File "d:\govtech\apps\carla-cctv\_runonce.log"
