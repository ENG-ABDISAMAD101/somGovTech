#include "moga/traffic/idm.hpp"

#include <algorithm>
#include <cmath>

namespace moga {

float idm_accel(float v, float v_lead, float gap, const IdmParams& p) {
  gap = std::max(gap, 0.1f);
  const float dv = v - v_lead;
  const float s_star = p.s0 + std::max(0.0f, v * p.T + (v * dv) / (2.0f * std::sqrt(p.a * p.b)));
  const float free = 1.0f - std::pow(std::max(v, 0.0f) / p.v0, p.delta);
  const float interact = -std::pow(s_star / gap, 2.0f);
  return std::clamp(p.a * (free + interact), -8.0f, p.a);
}

}  // namespace moga
