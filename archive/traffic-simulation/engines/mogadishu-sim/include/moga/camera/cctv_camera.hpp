#pragma once
#include <glm/mat4x4.hpp>
#include <glm/vec3.hpp>
#include <string>

namespace moga {

struct CctvConfig {
  std::string id = "CAM-KM4";
  std::string name = "KM4 North";
  glm::vec3 pole_base{0.0f, 0.0f, 0.0f};
  float mount_height = 6.5f;   // meters — realistic CCTV
  float yaw_deg = 35.0f;       // look direction
  float pitch_deg = -18.0f;    // fixed downward tilt (stable horizon)
  float roll_deg = 0.0f;       // MUST stay 0 — no slope look
  float fov_y_deg = 70.0f;
  float near_plane = 0.2f;
  float far_plane = 400.0f;
  float wind_amp_deg = 0.04f;  // < 0.05 deg micro-vibration
  float wind_freq_hz = 0.7f;
  // Lens / sensor look
  float barrel_k1 = -0.08f;
  float vignette = 0.35f;
  float noise = 0.04f;
  bool night_mode = false;
};

/** Fixed pole CCTV — no free-look roll, no terrain slope. */
class CctvCamera {
 public:
  explicit CctvCamera(CctvConfig cfg = {});

  void set_config(const CctvConfig& cfg) { cfg_ = cfg; }
  const CctvConfig& config() const { return cfg_; }

  void update(double sim_time);
  glm::mat4 view() const { return view_; }
  glm::mat4 proj(float aspect) const;
  glm::vec3 eye() const { return eye_; }
  glm::vec3 forward() const { return forward_; }

  /** World → NDC for overlay projection. */
  bool project_world(const glm::vec3& world, float aspect, glm::vec2& ndc) const;

 private:
  CctvConfig cfg_;
  glm::mat4 view_{1.0f};
  glm::vec3 eye_{0.0f};
  glm::vec3 forward_{0.0f, 0.0f, -1.0f};
};

}  // namespace moga
