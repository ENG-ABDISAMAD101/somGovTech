#pragma once

namespace moga {

/** Fixed physics step: 120 Hz. Render interpolates between states. */
inline constexpr double kPhysicsHz = 120.0;
inline constexpr double kPhysicsDt = 1.0 / kPhysicsHz;

class Clock {
 public:
  void reset();
  /** Advance wall clock; returns render frame delta clamped. */
  double tick();
  double elapsed() const { return elapsed_; }
  int physics_steps_pending(double& accumulator) const;

 private:
  double last_ = 0.0;
  double elapsed_ = 0.0;
};

double now_seconds();

}  // namespace moga
