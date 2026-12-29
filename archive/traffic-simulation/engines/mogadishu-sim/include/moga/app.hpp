#pragma once
#include "moga/camera/cctv_camera.hpp"
#include "moga/core/window.hpp"
#include "moga/detect/plate_tracker.hpp"
#include "moga/map/city_builder.hpp"
#include "moga/map/road_network.hpp"
#include "moga/render/renderer.hpp"
#include "moga/traffic/fleet.hpp"

#include <memory>
#include <vector>

namespace moga {

class App {
 public:
  bool init();
  int run();

 private:
  std::unique_ptr<Window> window_;
  Renderer renderer_;
  RoadNetwork roads_;
  std::vector<Mesh> buildings_;
  Fleet fleet_;
  CctvCamera cctv_;
  PlateTracker tracker_;
  double sim_time_ = 0.0;
  int camera_index_ = 0;
  std::vector<CctvConfig> camera_presets_;

  void setup_cameras();
  void handle_input();
  void physics_step(double dt);
  void render_frame(float alpha);
};

}  // namespace moga
