#include "moga/core/time.hpp"

#include <GLFW/glfw3.h>
#include <algorithm>
#include <cmath>

namespace moga {

double now_seconds() { return glfwGetTime(); }

void Clock::reset() {
  last_ = now_seconds();
  elapsed_ = 0.0;
}

double Clock::tick() {
  const double t = now_seconds();
  double dt = t - last_;
  last_ = t;
  dt = std::clamp(dt, 0.0, 0.05);
  elapsed_ += dt;
  return dt;
}

int Clock::physics_steps_pending(double& accumulator) const {
  int steps = 0;
  while (accumulator >= kPhysicsDt && steps < 8) {
    accumulator -= kPhysicsDt;
    ++steps;
  }
  return steps;
}

}  // namespace moga
