@echo off
setlocal
cd /d %~dp0\..

where cmake >nul 2>&1
if errorlevel 1 (
  echo Install CMake first: winget install Kitware.CMake
  exit /b 1
)

if not exist build mkdir build

REM Prefer MSVC if available
where cl >nul 2>&1
if not errorlevel 1 (
  cmake -B build -G "Visual Studio 17 2022" -A x64
  cmake --build build --config Release
  exit /b %errorlevel%
)

where clang++ >nul 2>&1
if not errorlevel 1 (
  cmake -B build -G "Ninja" -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_COMPILER=clang++ -DCMAKE_C_COMPILER=clang
  if errorlevel 1 cmake -B build -G "MinGW Makefiles" -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_COMPILER=clang++ -DCMAKE_C_COMPILER=clang
  cmake --build build -j
  exit /b %errorlevel%
)

echo No C++ compiler on PATH. Install Visual Studio 2022 Build Tools or LLVM-MinGW.
echo If clang fails with "Application Control policy has blocked this file", allow the toolchain in WDAC/AppLocker.
exit /b 1
