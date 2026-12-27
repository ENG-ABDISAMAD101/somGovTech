@echo off
setlocal
cd /d %~dp0\..
where py >nul 2>&1
py -3.10 -m venv .venv310
if errorlevel 1 (
  echo Install Python 3.10 first: winget install Python.Python.3.10
  exit /b 1
)
call .venv310\Scripts\activate.bat
python -m pip install --upgrade pip wheel setuptools
python -m pip install -r requirements.txt

REM Install matching CARLA egg from the Unreal package
set EGG=
for %%G in ("%CARLA_ROOT%\PythonAPI\carla\dist\carla-0.9.15-py3.10*.egg") do set EGG=%%G
if "%EGG%"=="" for %%G in ("D:\CARLA\CARLA_0.9.15\WindowsNoEditor\PythonAPI\carla\dist\carla-0.9.15-py3.10*.egg") do set EGG=%%G
if "%EGG%"=="" for %%G in ("C:\CARLA_0.9.15\WindowsNoEditor\PythonAPI\carla\dist\carla-0.9.15-py3.10*.egg") do set EGG=%%G
if not "%EGG%"=="" (
  echo Installing %EGG%
  python -m easy_install "%EGG%"
) else (
  echo WARNING: carla-0.9.15 egg not found yet. Extract CARLA zip first, then re-run this script.
)
python -c "import carla; print('carla OK', carla.__file__)"
echo Done.
