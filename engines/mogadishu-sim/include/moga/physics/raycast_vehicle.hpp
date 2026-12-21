#pragma once
#include <glm/gtc/quaternion.hpp>
#include <glm/vec3.hpp>

namespace moga {

/** Simple raycast vehicle at fixed 120 Hz.
 *  Not a full Bullet/Jolt port — suspension + tire lateral/long forces.
 *  Limitation: soft-body contacts and complex collisions deferred to Jolt integration. */
struct VehicleInput {
  float throttle = 0.0f;  // 0..1
  float brake = 0.0f;     // 0..1
  float steer = 0.0f;     // -1..1
};

struct VehicleState {
  glm::vec3 position{0.0f};
  glm::vec3 velocity{0.0f};
  float yaw = 0.0f;
  float yaw_rate = 0.0f;
  float speed = 0.0f;  // m/s along heading
  float steer_angle = 0.0f;
  float wheel_rot = 0.0f;
  bool braking = false;
};

struct VehicleParams {
  float mass = 1400.0f;
  float max_steer = 0.55f;
  float engine_force = 5200.0f;
  float brake_force = 9000.0f;
  float drag = 0.42f;
  float rolling_resist = 180.0f;
  float wheelbase = 2.6f;
  float track = 1.55f;
  float cg_height = 0.55f;
};

class RaycastVehicle {
 public:
  explicit RaycastVehicle(const VehicleParams& p = {});

  void reset(const glm::vec3& pos, float yaw);
  void set_input(const VehicleInput& in) { input_ = in; }
  void step(double dt);

  const VehicleState& state() const { return state_; }
  VehicleState& state() { return state_; }
  const VehicleParams& params() const { return params_; }

  /** Interpolate for rendering between previous and current physics states. */
  VehicleState interpolate(const VehicleState& prev, float alpha) const;

 private:
  VehicleParams params_;
  VehicleInput input_{};
  VehicleState state_{};
  VehicleState prev_{};
};

}  // namespace moga
