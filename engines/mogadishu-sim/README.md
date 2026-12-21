# Mogadishu Traffic + CCTV Sim (C++)

Real C++20 simulation engine for Mogadishu corridors: flat city (no slope),
stable pole CCTV, IDM traffic without pile-ups, plate GT export.

This is **not** the Three.js `/traffic` page. The web UI can later connect as a
viewer; the source of truth is this native engine.

## Honest scope (v0.1)

| Feature | Status |
|---|---|
| OpenGL 4.6 forward PBR-ish + CCTV lens look | **Working** |
| Vulkan / cascaded shadows / SSAO / TAA | Not in v0.1 — needs LunarG SDK + larger pass graph |
| 120 Hz raycast vehicle + render interp | **Working** |
| Bullet / Jolt | Not linked yet — custom bicycle/raycast model first |
| IDM following + lane separation (~0 collisions) | **Working** |
| Mogadishu builtin roads (from `data/geo/mogadishu.json`) | **Working** |
| OSM XML highway loader | **Working** (minimal; no turn restrictions) |
| Procedural mid-poly vehicles + rear plate geometry | **Working** (not licensed glTF packs) |
| Stable CCTV (roll=0, fixed pitch, &lt;0.05° wind) | **Working** |
| Plate tracker + GT JSON export | **Working** (GT + legibility OCR gate) |
| YOLO / TensorRT / RapidOCR | Optional next — `MOGA_WITH_ONNX` not enabled |

## Layout

```
engines/mogadishu-sim/
  CMakeLists.txt
  include/moga/{core,render,physics,traffic,map,camera,detect}/
  src/...
  assets/shaders/
  tests/smoke_test.cpp
  README.md
```

## Dependencies (FetchContent)

- GLFW 3.4
- GLM 1.0.1
- stb (headers)

System: OpenGL 4.6 driver, CMake ≥ 3.24, C++20 compiler (MSVC 2022 / Clang / GCC).

## Build (Windows)

```bat
winget install Kitware.CMake
winget install Microsoft.VisualStudio.2022.BuildTools
cd engines\mogadishu-sim
tools\build.bat
build\Release\moga_smoke.exe
build\Release\mogadishu_sim.exe
```

Or Ninja + Clang (if not blocked by WDAC):

```bat
cmake -B build -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_COMPILER=clang++
cmake --build build
build\moga_smoke.exe
build\mogadishu_sim.exe
```

**Note:** On locked-down Windows, WDAC/AppLocker may block `clang-23.exe`
(`Application Control policy has blocked this file`). Use VS Build Tools, or
allowlist the compiler. CMake itself installs fine; the compiler binary is what
gets blocked.

## Build (Linux)

```bash
sudo apt install cmake ninja-build g++ libgl1-mesa-dev libx11-dev libxi-dev libxcursor-dev libxinerama-dev libxrandr-dev
cd engines/mogadishu-sim
cmake -B build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build build
./build/moga_smoke
./build/mogadishu_sim
```

## Controls

| Key | Action |
|---|---|
| Left / A | Previous CCTV camera |
| Right / D | Next CCTV camera |
| G | Export `moga_gt_frame.json` ground truth |
| Esc | Quit |

## Step plan (verify each)

1. **Road + car** — `moga_smoke` checks builtin Mogadishu paths + vehicle accelerates on flat Y=0  
2. **CCTV** — roll locked 0; pitch fixed; wind &lt; 0.05°  
3. **Traffic** — IDM fleet, overlap count near 0  
4. **Map** — `load_osm_xml("mogadishu.osm")` when you drop an OSM extract in `assets/maps/`  
5. **Plates** — press `G` → `moga_gt_frame.json` with boxes + plate text + confidence  

## Performance target

v0.1 target on a mid GPU: 1080p, ~48–200 agents, 60 FPS with vsync.  
Scale-up path: instancing, LOD glTF, Vulkan + culling.

## OSM extract (optional)

```bash
# Example with osmium (install separately)
osmium extract -b 45.28,2.00,45.42,2.12 somalia-latest.osm.pbf -o assets/maps/mogadishu.osm
```

Then call `RoadNetwork::load_osm_xml` from `App::init` instead of builtin.
