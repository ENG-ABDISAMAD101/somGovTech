@echo off
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\Common7\Tools\VsDevCmd.bat" -arch=x64
cd /d d:\govtech\engines\mogadishu-sim
cmake --build build --config Release --parallel
echo BUILD_EXIT=%ERRORLEVEL%
dir /s /b build\Release\*.exe 2>nul
if exist build\Release\moga_smoke.exe (
  build\Release\moga_smoke.exe
  echo SMOKE_EXIT=%ERRORLEVEL%
)
