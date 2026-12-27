cmake_minimum_required(VERSION 3.24)
project(mogadishu_sim LANGUAGES CXX C VERSION 0.1.0)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

option(MOGA_BUILD_TESTS "Build unit smoke tests" ON)

include(FetchContent)
set(FETCHCONTENT_QUIET OFF)

# --- GLFW ---
FetchContent_Declare(
  glfw
  GIT_REPOSITORY https://github.com/glfw/glfw.git
  GIT_TAG 3.4
  GIT_SHALLOW TRUE
)
set(GLFW_BUILD_DOCS OFF CACHE BOOL "" FORCE)
set(GLFW_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(GLFW_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
FetchContent_MakeAvailable(glfw)

# --- GLM ---
FetchContent_Declare(
  glm
  GIT_REPOSITORY https://github.com/g-truc/glm.git
  GIT_TAG 1.0.1
  GIT_SHALLOW TRUE
)
FetchContent_MakeAvailable(glm)

# --- stb (header-only, single-file image write for GT dumps) ---
FetchContent_Declare(
  stb
  GIT_REPOSITORY https://github.com/nothings/stb.git
  GIT_TAG master
  GIT_SHALLOW TRUE
)
FetchContent_MakeAvailable(stb)

add_library(moga_stb INTERFACE)
target_include_directories(moga_stb INTERFACE ${stb_SOURCE_DIR})

# --- Engine library ---
set(MOGA_SOURCES
  src/core/window.cpp
  src/core/time.cpp
  src/core/log.cpp
  src/render/gl_loader.cpp
  src/render/shader.cpp
  src/render/mesh.cpp
  src/render/renderer.cpp
  src/render/vehicle_mesh.cpp
  src/render/hud_lines.cpp
  src/physics/raycast_vehicle.cpp
  src/traffic/idm.cpp
  src/traffic/fleet.cpp
  src/map/geo.cpp
  src/map/road_network.cpp
  src/map/osm_loader.cpp
  src/map/city_builder.cpp
  src/camera/cctv_camera.cpp
  src/detect/plate_tracker.cpp
  src/detect/gt_exporter.cpp
  src/app.cpp
)

add_library(moga_engine STATIC ${MOGA_SOURCES})
target_include_directories(moga_engine
  PUBLIC
    ${CMAKE_CURRENT_SOURCE_DIR}/include
  PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/src
)
target_link_libraries(moga_engine
  PUBLIC
    glfw
    glm::glm
    moga_stb
)
if(WIN32)
  target_link_libraries(moga_engine PUBLIC opengl32)
elseif(APPLE)
  find_library(COCOA_LIBRARY Cocoa)
  find_library(IOKIT_LIBRARY IOKit)
  target_link_libraries(moga_engine PUBLIC ${COCOA_LIBRARY} ${IOKIT_LIBRARY})
else()
  find_package(OpenGL REQUIRED)
  target_link_libraries(moga_engine PUBLIC OpenGL::GL)
endif()

target_compile_definitions(moga_engine
  PUBLIC
    MOGA_ASSETS_DIR="${CMAKE_CURRENT_SOURCE_DIR}/assets"
    GLM_FORCE_RADIANS
    GLM_FORCE_DEPTH_ZERO_TO_ONE
    NOMINMAX
    WIN32_LEAN_AND_MEAN
    _CRT_SECURE_NO_WARNINGS
)

if(MSVC)
  target_compile_options(moga_engine PRIVATE /W4 /permissive-)
else()
  target_compile_options(moga_engine PRIVATE -Wall -Wextra -Wpedantic)
endif()

add_executable(mogadishu_sim src/main.cpp)
target_link_libraries(mogadishu_sim PRIVATE moga_engine)

# Copy shaders next to binary for runtime
add_custom_command(TARGET mogadishu_sim POST_BUILD
  COMMAND ${CMAKE_COMMAND} -E copy_directory
    ${CMAKE_CURRENT_SOURCE_DIR}/assets
    $<TARGET_FILE_DIR:mogadishu_sim>/assets
)

if(MOGA_BUILD_TESTS)
  add_executable(moga_smoke tests/smoke_test.cpp)
  target_link_libraries(moga_smoke PRIVATE moga_engine)
  enable_testing()
  add_test(NAME smoke COMMAND moga_smoke)
endif()

message(STATUS "Mogadishu Sim ${PROJECT_VERSION}")
message(STATUS "  Renderer: OpenGL 4.6 core (Vulkan path documented; needs LunarG SDK)")
message(STATUS "  Physics:  custom 120 Hz raycast vehicle")
message(STATUS "  Map:      Mogadishu geo + OSM XML loader")
