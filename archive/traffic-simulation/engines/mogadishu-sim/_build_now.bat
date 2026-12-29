@echo off
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\Common7\Tools\VsDevCmd.bat" -arch=x64
cd /d d:\govtech\engines\mogadishu-sim
cmake -B build -G "Visual Studio 17 2022" -A x64
if errorlevel 1 exit /b 1
cmake --build build --config Release --parallel
echo BUILD_EXIT=%ERRORLEVEL%
dir /s /b build\*.exe
