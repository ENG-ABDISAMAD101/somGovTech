#pragma once
#include "moga/render/mesh.hpp"
#include <string>

namespace moga {

enum class VehicleKind { Sedan, Suv, Pickup, Minibus, Bajaj, Motorbike, Truck };

/** Procedural mid-poly vehicle hulls (no copyrighted game assets).
 *  ~2k–8k tris depending on kind. Swap for glTF LODs when assets are licensed. */
Mesh build_vehicle_mesh(VehicleKind kind);

struct VehicleVisual {
  VehicleKind kind = VehicleKind::Sedan;
  glm::vec3 body_color{0.12f, 0.14f, 0.18f};
  std::string plate_text = "MGD-0000";
};

}  // namespace moga
