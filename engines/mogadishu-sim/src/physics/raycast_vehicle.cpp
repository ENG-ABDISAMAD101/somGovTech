#include "moga/physics/raycast_vehicle.hpp"

#include <algorithm>
#include <cmath>

namespace moga {

RaycastVehicle::RaycastVehicle(const VehicleParams& p) : params_(p) {}

void RaycastVehicle::reset(const glm::vec3& pos, float yaw) {
  state_ = {};
  state_.position = pos;
  state_.position.y = 0.0f;  // flat city lock
  state_.yaw = yaw;
  prev_ = state_;
}

void RaycastVehicle::step(double dt) {
  prev_ = state_;
  const float dts = static_cast<float>(dt);

  // Steer dynamics
  const float steer_target = input_.steer * params_.max_steer;
  state_.steer_angle += (steer_target - state_.steer_angle) * std::min(1.0f, dts * 8.0f);

  const float heading = state_.yaw;
  const glm::vec3 forward{std::sin(heading), 0.0f, std::cos(heading)};

  float force = input_.throttle * params_.engine_force - input_.brake * params_.brake_force;
  state_.braking = input_.brake > 0.05f;

  // Longitudinal: F = m a, with drag ~ v^2 and rolling resist
  const float v = state_.speed;
  const float drag = params_.drag * v * std::abs(v);
  const float resist = params_.rolling_resist * (v >= 0.0f ? 1.0f : -1.0f);
  float accel = (force - drag - resist) / params_.mass;
  if (input_.brake > 0.05f && std::abs(v) < 0.35f) {
    state_.speed = 0.0f;
    accel = 0.0f;
  }
  state_.speed += accel * dts;
  state_.speed = std::clamp(state_.speed, -8.0f, 35.0f);

  // Bicycle model yaw
  if (std::abs(state_.speed) > 0.05f) {
    const float beta = std::atan(0.5f * std::tan(state_.steer_angle));
    state_.yaw_rate = state_.speed * std::tan(state_.steer_angle) / params_.wheelbase;
    state_.yaw += state_.yaw_rate * dts;
    state_.velocity = forward * state_.speed;
    // slight side slip damping
    state_.position += (forward * std::cos(beta) +
                        glm::vec3{forward.z, 0, -forward.x} * std::sin(beta)) *
                       state_.speed * dts;
  } else {
    state_.yaw_rate = 0.0f;
    state_.velocity = {0, 0, 0};
  }

  state_.position.y = 0.0f;  // never climb slopes
  state_.wheel_rot += state_.speed * dts / 0.32f;
}

VehicleState RaycastVehicle::interpolate(const VehicleState& prev, float alpha) const {
  VehicleState out = state_;
  out.position = glm::mix(prev.position, state_.position, alpha);
  out.position.y = 0.0f;
  // yaw lerp
  float dy = state_.yaw - prev.yaw;
  while (dy > 3.14159265f) dy -= 6.2831853f;
  while (dy < -3.14159265f) dy += 6.2831853f;
  out.yaw = prev.yaw + dy * alpha;
  out.speed = glm::mix(prev.speed, state_.speed, alpha);
  out.steer_angle = glm::mix(prev.steer_angle, state_.steer_angle, alpha);
  out.wheel_rot = glm::mix(prev.wheel_rot, state_.wheel_rot, alpha);
  out.velocity = glm::mix(prev.velocity, state_.velocity, alpha);
  return out;
}

}  // namespace moga
