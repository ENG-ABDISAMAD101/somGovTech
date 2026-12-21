#include "moga/camera/cctv_camera.hpp"

#include <glm/gtc/matrix_transform.hpp>
#include <cmath>

namespace moga {

CctvCamera::CctvCamera(CctvConfig cfg) : cfg_(std::move(cfg)) { update(0.0); }

void CctvCamera::update(double sim_time) {
  // Stable horizon: roll forced to 0. Only tiny wind on yaw/pitch.
  const float wind =
      cfg_.wind_amp_deg * 0.017453292f *
      std::sin(static_cast<float>(sim_time) * cfg_.wind_freq_hz * 6.2831853f);

  const float yaw = (cfg_.yaw_deg) * 0.017453292f + wind * 0.25f;
  const float pitch = (cfg_.pitch_deg) * 0.017453292f + wind * 0.15f;
  constexpr float roll = 0.0f;  // NEVER slope the CCTV

  eye_ = cfg_.pole_base + glm::vec3{0.0f, cfg_.mount_height, 0.0f};

  const float cy = std::cos(yaw);
  const float sy = std::sin(yaw);
  const float cp = std::cos(pitch);
  const float sp = std::sin(pitch);

  // Forward with yaw then pitch; up is world Y projected to keep horizon level
  forward_ = glm::normalize(glm::vec3{sy * cp, sp, cy * cp});
  glm::vec3 world_up{0.0f, 1.0f, 0.0f};
  glm::vec3 right = glm::normalize(glm::cross(forward_, world_up));
  // If looking nearly straight up/down, stabilize
  if (glm::length(right) < 1e-4f) right = {1, 0, 0};
  glm::vec3 up = glm::normalize(glm::cross(right, forward_));
  (void)roll;

  view_ = glm::lookAt(eye_, eye_ + forward_, up);
}

glm::mat4 CctvCamera::proj(float aspect) const {
  return glm::perspective(glm::radians(cfg_.fov_y_deg), aspect, cfg_.near_plane, cfg_.far_plane);
}

bool CctvCamera::project_world(const glm::vec3& world, float aspect, glm::vec2& ndc) const {
  const glm::vec4 clip = proj(aspect) * view_ * glm::vec4(world, 1.0f);
  if (clip.w <= 0.01f) return false;
  ndc = glm::vec2{clip.x / clip.w, clip.y / clip.w};
  return ndc.x >= -1.2f && ndc.x <= 1.2f && ndc.y >= -1.2f && ndc.y <= 1.2f;
}

}  // namespace moga
