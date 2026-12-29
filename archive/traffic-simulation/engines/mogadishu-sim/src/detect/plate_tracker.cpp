#include "moga/detect/plate_tracker.hpp"
#include "moga/render/renderer.hpp"

#include <algorithm>
#include <cmath>

namespace moga {

void PlateTracker::update(const CctvCamera& cam, const std::vector<DrawVehicle>& vehicles,
                          const std::vector<float>& speeds, int frame_w, int frame_h,
                          double sim_time) {
  dets_.clear();
  const float aspect = static_cast<float>(frame_w) / std::max(frame_h, 1);

  for (size_t i = 0; i < vehicles.size(); ++i) {
    const auto& v = vehicles[i];
    // Approximate vehicle center and rear plate world points
    const glm::vec3 center = glm::vec3(v.model[3]);
    const glm::vec3 back = glm::vec3(v.model * glm::vec4(0.0f, 0.45f, -2.0f, 1.0f));
    const glm::vec3 top = center + glm::vec3{0, 1.4f, 0};

    glm::vec2 ndc_c, ndc_b, ndc_t;
    if (!cam.project_world(center, aspect, ndc_c)) continue;
    cam.project_world(back, aspect, ndc_b);
    cam.project_world(top, aspect, ndc_t);

    auto to_px = [&](const glm::vec2& ndc) {
      return glm::vec2{(ndc.x * 0.5f + 0.5f) * frame_w, (1.0f - (ndc.y * 0.5f + 0.5f)) * frame_h};
    };
    const glm::vec2 pc = to_px(ndc_c);
    const glm::vec2 pb = to_px(ndc_b);
    const glm::vec2 pt = to_px(ndc_t);
    const float h = std::max(18.0f, std::abs(pt.y - pc.y) * 2.2f);
    const float w = h * 1.6f;

    Detection d;
    d.track_id = v.track_id >= 0 ? v.track_id : static_cast<int>(i + 1);
    d.x = pc.x - w * 0.5f;
    d.y = pc.y - h * 0.5f;
    d.w = w;
    d.h = h;
    d.plate_w = std::max(12.0f, w * 0.35f);
    d.plate_h = std::max(8.0f, h * 0.18f);
    d.plate_x = pb.x - d.plate_w * 0.5f;
    d.plate_y = pb.y - d.plate_h * 0.5f;
    d.speed_mps = (i < speeds.size()) ? speeds[i] : 0.0f;
    d.plate_text = v.plate;

    // Legibility gate ~10–30 m: use plate pixel height as proxy
    d.plate_readable = d.plate_h >= 10.0f && d.plate_h <= 80.0f;
    d.confidence = d.plate_readable ? std::clamp(d.plate_h / 40.0f, 0.35f, 0.98f) : 0.15f;

    if (d.plate_readable && d.plate_text != last_seen_plate_) {
      PlateLogEntry e;
      e.time = sim_time;
      e.camera_id = cam.config().id;
      e.plate = d.plate_text;
      e.track_id = d.track_id;
      e.confidence = d.confidence;
      e.direction = d.speed_mps >= 0 ? "along" : "against";
      log_.push_back(e);
      if (log_.size() > 500) log_.erase(log_.begin(), log_.begin() + 100);
      last_seen_plate_ = d.plate_text;
    }
    dets_.push_back(d);
  }
}

}  // namespace moga
