#include "moga/app.hpp"
#include "moga/core/log.hpp"
#include "moga/core/time.hpp"
#include "moga/detect/gt_exporter.hpp"
#include "moga/map/geo.hpp"

#include <GLFW/glfw3.h>
#include <glm/gtc/matrix_transform.hpp>

#include <cstdio>
#include <sstream>

namespace moga {

void App::setup_cameras() {
  camera_presets_.clear();
  auto add = [&](const char* id, const char* name, double lon, double lat, float yaw) {
    CctvConfig c;
    c.id = id;
    c.name = name;
    c.pole_base = project_ll(lon, lat);
    c.mount_height = 6.5f;
    c.yaw_deg = yaw;
    c.pitch_deg = -18.0f;
    c.roll_deg = 0.0f;
    c.fov_y_deg = 70.0f;
    c.wind_amp_deg = 0.04f;
    c.vignette = 0.32f;
    c.noise = 0.035f;
    c.barrel_k1 = -0.07f;
    camera_presets_.push_back(c);
  };
  add("CAM-KM4", "KM4 North", 45.3182, 2.0469, 40.0f);
  add("CAM-MAKA", "Maka al Mukarama", 45.309, 2.0418, 55.0f);
  add("CAM-AIR", "Airport Gate", 45.3095, 2.028, 20.0f);
  add("CAM-BAK", "Bakara Approach", 45.3188, 2.0406, 0.0f);
  add("CAM-SAY", "Sayidka", 45.3215, 2.056, 15.0f);
  add("CAM-LIDO", "Lido", 45.339, 2.046, -30.0f);
  camera_index_ = 0;
  cctv_ = CctvCamera(camera_presets_[0]);
}

bool App::init() {
  WindowConfig cfg;
  cfg.width = 1920;
  cfg.height = 1080;
  cfg.title = "Mogadishu Sim — C++ CCTV Traffic";
  cfg.vsync = true;
  window_ = std::make_unique<Window>(cfg);

  if (!roads_.load_mogadishu_builtin()) {
    log_error("Failed to load Mogadishu roads");
    return false;
  }
  fleet_.spawn_on_network(roads_, 48, 0x51C0EAD1u);
  setup_cameras();

  if (!renderer_.init(window_->width(), window_->height())) return false;
  roads_.rebuild_mesh();
  buildings_ = build_corridor_buildings(roads_);
  log_info("App init OK — flat Mogadishu corridors + IDM fleet + stable CCTV");
  return true;
}

void App::handle_input() {
  if (window_->key_down(GLFW_KEY_ESCAPE)) {
    glfwSetWindowShouldClose(window_->handle(), 1);
  }
  static bool prev_left = false;
  static bool prev_right = false;
  static bool prev_g = false;
  const bool left = window_->key_down(GLFW_KEY_LEFT) || window_->key_down(GLFW_KEY_A);
  const bool right = window_->key_down(GLFW_KEY_RIGHT) || window_->key_down(GLFW_KEY_D);
  const bool g = window_->key_down(GLFW_KEY_G);
  if (left && !prev_left && !camera_presets_.empty()) {
    camera_index_ = (camera_index_ + static_cast<int>(camera_presets_.size()) - 1) %
                    static_cast<int>(camera_presets_.size());
    cctv_.set_config(camera_presets_[static_cast<size_t>(camera_index_)]);
  }
  if (right && !prev_right && !camera_presets_.empty()) {
    camera_index_ = (camera_index_ + 1) % static_cast<int>(camera_presets_.size());
    cctv_.set_config(camera_presets_[static_cast<size_t>(camera_index_)]);
  }
  if (g && !prev_g) {
    std::vector<DrawVehicle> dv;
    std::vector<float> speeds;
    for (const auto& a : fleet_.agents()) {
      DrawVehicle d;
      d.model = glm::translate(glm::mat4(1.0f), a.render_state.position) *
                glm::rotate(glm::mat4(1.0f), a.render_state.yaw, {0, 1, 0});
      d.kind = a.kind;
      d.color = a.color;
      d.plate = a.plate;
      d.track_id = a.id;
      dv.push_back(d);
      speeds.push_back(a.speed);
    }
    tracker_.update(cctv_, dv, speeds, window_->width(), window_->height(), sim_time_);
    export_frame_gt("moga_gt_frame.json", cctv_.config().id, sim_time_, window_->width(),
                    window_->height(), tracker_.detections());
    log_info("Wrote moga_gt_frame.json");
  }
  prev_left = left;
  prev_right = right;
  prev_g = g;
}

void App::physics_step(double dt) { fleet_.step(roads_, dt); }

void App::render_frame(float alpha) {
  fleet_.prepare_render(alpha);
  cctv_.update(sim_time_);
  renderer_.resize(window_->width(), window_->height());
  renderer_.begin_frame(cctv_);
  renderer_.draw_world(roads_, buildings_);

  std::vector<DrawVehicle> dv;
  std::vector<float> speeds;
  dv.reserve(fleet_.agents().size());
  for (const auto& a : fleet_.agents()) {
    DrawVehicle d;
    d.model = glm::translate(glm::mat4(1.0f), a.render_state.position) *
              glm::rotate(glm::mat4(1.0f), a.render_state.yaw, {0, 1, 0});
    d.kind = a.kind;
    d.color = a.color;
    d.plate = a.plate;
    d.track_id = a.id;
    dv.push_back(d);
    speeds.push_back(a.speed);
  }
  renderer_.draw_vehicles(dv);
  tracker_.update(cctv_, dv, speeds, window_->width(), window_->height(), sim_time_);
  renderer_.draw_overlays(cctv_, tracker_.detections());
  renderer_.end_frame();

  // Console HUD (timestamp + camera + plate reads) — no shaky HTML
  static double last_print = -1.0;
  if (sim_time_ - last_print > 1.0) {
    last_print = sim_time_;
    std::ostringstream oss;
    oss << cctv_.config().id << " | t=" << static_cast<int>(sim_time_) << "s | vehicles="
        << fleet_.agents().size() << " | plates=";
    int n = 0;
    for (const auto& d : tracker_.detections()) {
      if (!d.plate_readable) continue;
      if (n++) oss << ",";
      oss << d.plate_text << "(" << static_cast<int>(d.confidence * 100) << "%)";
      if (n >= 5) break;
    }
    log_info(oss.str());
  }
}

int App::run() {
  Clock clock;
  clock.reset();
  double accumulator = 0.0;

  while (!window_->should_close()) {
    window_->poll();
    handle_input();

    const double frame_dt = clock.tick();
    accumulator += frame_dt;
    int steps = 0;
    while (accumulator >= kPhysicsDt && steps < 8) {
      physics_step(kPhysicsDt);
      sim_time_ += kPhysicsDt;
      accumulator -= kPhysicsDt;
      ++steps;
    }
    const float alpha = static_cast<float>(accumulator / kPhysicsDt);
    render_frame(alpha);
    window_->swap();
  }
  renderer_.shutdown();
  return 0;
}

}  // namespace moga
