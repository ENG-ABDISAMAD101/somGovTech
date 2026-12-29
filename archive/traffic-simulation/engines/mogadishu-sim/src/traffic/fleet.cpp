#include "moga/traffic/fleet.hpp"

#include <algorithm>
#include <cmath>
#include <random>

namespace moga {
namespace {

const char* kPlates[] = {"MGD-4821", "M3L91",   "BN-2290", "SO-10021", "MGD-1104", "HW-8831",
                         "KA-4412",  "WD-7720", "AB-3091", "DH-5518",  "BK-2201",  "LD-6644",
                         "HJ-4402",  "DG-7781", "SO-2204", "VN-8805"};

VehicleKind pick_kind(uint32_t u) {
  static const VehicleKind k[] = {VehicleKind::Sedan,    VehicleKind::Sedan, VehicleKind::Suv,
                                  VehicleKind::Bajaj,    VehicleKind::Minibus, VehicleKind::Motorbike,
                                  VehicleKind::Pickup,   VehicleKind::Truck, VehicleKind::Sedan};
  return k[u % (sizeof(k) / sizeof(k[0]))];
}

}  // namespace

void Fleet::clear() { agents_.clear(); }

void Fleet::spawn_on_network(const RoadNetwork& net, int count, uint32_t seed) {
  agents_.clear();
  if (net.paths().empty() || count <= 0) return;
  std::mt19937 rng(seed);
  std::uniform_real_distribution<float> U(0.f, 1.f);

  for (int i = 0; i < count; ++i) {
    Agent a;
    a.id = i + 1;
    a.lane_index = static_cast<int>(rng() % net.paths().size());
    const auto& path = net.paths()[static_cast<size_t>(a.lane_index)];
    a.s = U(rng) * path.length;
    a.speed = 6.0f + U(rng) * 6.0f;
    a.target_speed = 10.0f + U(rng) * 6.0f;
    a.kind = pick_kind(rng());
    a.color = glm::vec3{0.15f + U(rng) * 0.7f, 0.12f + U(rng) * 0.55f, 0.1f + U(rng) * 0.55f};
    a.plate = kPlates[static_cast<size_t>(i) % (sizeof(kPlates) / sizeof(kPlates[0]))];

    const int lane = static_cast<int>(rng() % 4);
    const RoadSample samp = net.sample(a.lane_index, a.s);
    const float lat = net.lane_offset(lane, 4, path.half_width);
    const glm::vec3 right{std::cos(samp.yaw), 0, -std::sin(samp.yaw)};
    a.vehicle.reset(samp.position + right * lat, samp.yaw);
    a.vehicle.state().speed = a.speed;
    a.prev_state = a.vehicle.state();
    a.render_state = a.vehicle.state();
    // encode lane in unused yaw_rate field? keep separate via s only; re-sample each step
    agents_.push_back(std::move(a));
    agents_.back().vehicle.state().steer_angle = static_cast<float>(lane);  // stash lane id
  }
}

void Fleet::step(const RoadNetwork& net, double dt) {
  if (net.paths().empty()) return;

  // Sort proxies per path for IDM
  struct Key {
    int agent;
    float s;
  };
  std::vector<std::vector<Key>> by_path(net.paths().size());
  for (size_t i = 0; i < agents_.size(); ++i) {
    auto& a = agents_[i];
    if (a.lane_index < 0 || a.lane_index >= static_cast<int>(net.paths().size())) continue;
    by_path[static_cast<size_t>(a.lane_index)].push_back({static_cast<int>(i), a.s});
  }
  for (auto& lane : by_path) {
    std::sort(lane.begin(), lane.end(), [](const Key& x, const Key& y) { return x.s < y.s; });
  }

  for (size_t pi = 0; pi < by_path.size(); ++pi) {
    auto& lane = by_path[pi];
    const float plen = net.paths()[pi].length;
    for (size_t k = 0; k < lane.size(); ++k) {
      Agent& a = agents_[static_cast<size_t>(lane[k].agent)];
      float lead_v = a.target_speed;
      float gap = 40.0f;
      if (k + 1 < lane.size()) {
        const Agent& lead = agents_[static_cast<size_t>(lane[k + 1].agent)];
        gap = lead.s - a.s - 4.5f;
        lead_v = lead.speed;
      } else if (!lane.empty()) {
        // wrap
        const Agent& lead = agents_[static_cast<size_t>(lane.front().agent)];
        gap = (plen - a.s) + lead.s - 4.5f;
        lead_v = lead.speed;
      }
      IdmParams p = idm_;
      p.v0 = a.target_speed;
      const float acc = idm_accel(a.speed, lead_v, gap, p);
      a.speed = std::max(0.0f, a.speed + acc * static_cast<float>(dt));
      a.s += a.speed * static_cast<float>(dt);
      if (a.s > plen) a.s -= plen;
      if (a.s < 0) a.s += plen;

      const int stash_lane = static_cast<int>(std::lround(a.vehicle.state().steer_angle));
      const int lane_i = std::clamp(stash_lane, 0, 3);
      const RoadSample samp = net.sample(a.lane_index, a.s);
      const float lat = net.lane_offset(lane_i, 4, net.paths()[static_cast<size_t>(a.lane_index)].half_width);
      const glm::vec3 right{std::cos(samp.yaw), 0, -std::sin(samp.yaw)};

      a.prev_state = a.vehicle.state();
      VehicleInput in;
      // kinematic follow — still use vehicle integrator for smooth yaw/speed
      const float desired = a.speed;
      const float cur = a.vehicle.state().speed;
      if (desired > cur + 0.3f) {
        in.throttle = std::clamp((desired - cur) * 0.15f, 0.0f, 1.0f);
      } else if (desired < cur - 0.3f) {
        in.brake = std::clamp((cur - desired) * 0.2f, 0.0f, 1.0f);
      }
      // steer toward path yaw
      float dyaw = samp.yaw - a.vehicle.state().yaw;
      while (dyaw > 3.14159f) dyaw -= 6.28318f;
      while (dyaw < -3.14159f) dyaw += 6.28318f;
      in.steer = std::clamp(dyaw * 1.8f, -1.0f, 1.0f);
      a.vehicle.set_input(in);
      a.vehicle.step(dt);
      // Snap laterally to lane (prevents overlap across lanes); keep longitudinal from physics blend
      a.vehicle.state().position = samp.position + right * lat;
      a.vehicle.state().position.y = 0.0f;
      a.vehicle.state().yaw = samp.yaw;
      a.vehicle.state().speed = a.speed;
      a.vehicle.state().steer_angle = static_cast<float>(lane_i);  // keep stash
    }
  }

  resolve_overlaps(net);
}

void Fleet::resolve_overlaps(const RoadNetwork& net) {
  // Same-path same-lane separation
  for (size_t i = 0; i < agents_.size(); ++i) {
    for (size_t j = i + 1; j < agents_.size(); ++j) {
      auto& a = agents_[i];
      auto& b = agents_[j];
      if (a.lane_index != b.lane_index) continue;
      if (static_cast<int>(a.vehicle.state().steer_angle) != static_cast<int>(b.vehicle.state().steer_angle))
        continue;
      float ds = b.s - a.s;
      const float plen = net.paths()[static_cast<size_t>(a.lane_index)].length;
      if (ds < -plen * 0.5f) ds += plen;
      if (ds > plen * 0.5f) ds -= plen;
      const float min_gap = 5.0f;
      if (std::abs(ds) < min_gap) {
        const float push = (min_gap - std::abs(ds)) * 0.5f;
        if (ds >= 0) {
          b.s += push;
          a.s -= push;
        } else {
          a.s += push;
          b.s -= push;
        }
        a.speed = std::min(a.speed, b.speed);
      }
    }
  }
}

void Fleet::prepare_render(float alpha) {
  for (auto& a : agents_) {
    a.render_state = a.vehicle.interpolate(a.prev_state, alpha);
    a.render_state.position.y = 0.0f;
  }
}

}  // namespace moga
