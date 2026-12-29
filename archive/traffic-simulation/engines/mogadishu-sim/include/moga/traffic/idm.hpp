#pragma once

namespace moga {

/** Intelligent Driver Model — car-following acceleration (m/s^2). */
struct IdmParams {
  float v0 = 13.0f;      // desired speed m/s (~47 km/h urban)
  float T = 1.4f;        // time headway s
  float a = 1.2f;        // max accel
  float b = 2.0f;        // comfortable decel
  float s0 = 2.5f;       // min gap m
  float delta = 4.0f;
};

float idm_accel(float v, float v_lead, float gap, const IdmParams& p);

}  // namespace moga
