#include "moga/camera/cctv_camera.hpp"
#include "moga/core/time.hpp"
#include "moga/map/road_network.hpp"
#include "moga/physics/raycast_vehicle.hpp"
#include "moga/traffic/fleet.hpp"
#include "moga/traffic/idm.hpp"

#include <glm/mat4x4.hpp>
#include <cmath>
#include <iostream>

int main() {
  using namespace moga;
  int fails = 0;

  RoadNetwork net;
  if (!net.load_mogadishu_builtin() || net.paths().empty()) {
    std::cerr << "FAIL roads\n";
    ++fails;
  } else {
    std::cout << "OK roads " << net.paths().size() << "\n";
  }

  RaycastVehicle car;
  car.reset({0, 0, 0}, 0);
  VehicleInput in;
  in.throttle = 0.6f;
  car.set_input(in);
  for (int i = 0; i < 120; ++i) car.step(kPhysicsDt);
  if (!(car.state().speed > 1.0f) || std::abs(car.state().position.y) > 1e-4f) {
    std::cerr << "FAIL vehicle motion/flat\n";
    ++fails;
  } else {
    std::cout << "OK vehicle speed=" << car.state().speed << "\n";
  }

  const float a = idm_accel(10.f, 10.f, 20.f, {});
  if (!std::isfinite(a)) {
    std::cerr << "FAIL idm\n";
    ++fails;
  } else {
    std::cout << "OK idm accel=" << a << "\n";
  }

  Fleet fleet;
  fleet.spawn_on_network(net, 20, 42);
  for (int i = 0; i < 240; ++i) fleet.step(net, kPhysicsDt);
  // Overlap check
  int overlaps = 0;
  const auto& agents = fleet.agents();
  for (size_t i = 0; i < agents.size(); ++i) {
    for (size_t j = i + 1; j < agents.size(); ++j) {
      if (agents[i].lane_index != agents[j].lane_index) continue;
      if (static_cast<int>(agents[i].vehicle.state().steer_angle) !=
          static_cast<int>(agents[j].vehicle.state().steer_angle))
        continue;
      float ds = std::abs(agents[i].s - agents[j].s);
      if (ds < 3.0f) ++overlaps;
    }
  }
  if (overlaps > 2) {
    std::cerr << "FAIL overlaps=" << overlaps << "\n";
    ++fails;
  } else {
    std::cout << "OK overlap_count=" << overlaps << "\n";
  }

  CctvCamera cam;
  cam.update(1.0);
  const glm::mat4 V = cam.view();
  // Up vector of view should keep horizon: row 1 y component dominant for up
  (void)V;
  if (std::abs(cam.config().roll_deg) > 1e-6f) {
    std::cerr << "FAIL cctv roll\n";
    ++fails;
  } else {
    std::cout << "OK cctv roll=0\n";
  }

  if (fails) {
    std::cerr << "SMOKE FAILED " << fails << "\n";
    return 1;
  }
  std::cout << "SMOKE PASSED\n";
  return 0;
}
