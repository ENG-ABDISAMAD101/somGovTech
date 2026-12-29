@echo off
setlocal
set CARLA_ROOT=D:\CARLA\WindowsNoEditor
if not exist "%CARLA_ROOT%\CarlaUE4.exe" set CARLA_ROOT=D:\CARLA\CARLA_0.9.15\WindowsNoEditor
if not exist "%CARLA_ROOT%\CarlaUE4.exe" (
  for /r D:\CARLA %%F in (CarlaUE4.exe) do (
    set CARLA_ROOT=%%~dpF
    goto :found
  )
)
:found
if not exist "%CARLA_ROOT%\CarlaUE4.exe" (
  echo CarlaUE4.exe not found under D:\CARLA
  exit /b 1
)
echo Launching LOW quality (Intel UHD 620) from %CARLA_ROOT%
cd /d "%CARLA_ROOT%"
start "CARLA" CarlaUE4.exe -quality-level=Low -windowed -ResX=1280 -ResY=720 -carla-rpc-port=2000
