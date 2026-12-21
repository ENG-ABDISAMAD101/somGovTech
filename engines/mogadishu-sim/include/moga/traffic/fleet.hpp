#pragma once
#include "moga/map/road_network.hpp"
#include "moga/physics/raycast_vehicle.hpp"
#include "moga/render/vehicle_mesh.hpp"
#include "moga/traffic/idm.hpp"

#include <string>
#include <vector>

namespace moga {

struct Agent {
  int id = 0;
  int lane_index = 0;   // path index into RoadNetwork
  float s = 0.0f;       // arc length along path (m)
  float speed = 0.0f;   // m/s
  float target_speed = 12.0f;
  VehicleKind kind = VehicleKind::Sedan;
  glm::vec3 color{0.2f};
  std::string plate;
  RaycastVehicle vehicle;
  VehicleState render_state{};
  VehicleState prev_state{};
};

class Fleet {
 public:
  void clear();
  void spawn_on_network(const RoadNetwork& net, int count, uint32_t seed);
  void step(const RoadNetwork& net, double dt);
  void prepare_render(float alpha);

  const std::vector<Agent>& agents() const { return agents_; }
  std::vector<Agent>& agents() { return agents_; }

 private:
  std::vector<Agent> agents_;
  IdmParams idm_{};
  void resolve_overlaps(const RoadNetwork& net);
};

}  // namespace moga
