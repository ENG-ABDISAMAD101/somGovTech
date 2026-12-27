@echo off
setlocal
cd /d %~dp0\..
if not exist .venv310\Scripts\python.exe (
  echo Create venv first: scripts\setup_py310.bat
  exit /b 1
)
call .venv310\Scripts\activate.bat
python -m carla_cctv.server --mode carla --town Town10HD_Opt --vehicles 60 --weather sunny --http-port 5000
