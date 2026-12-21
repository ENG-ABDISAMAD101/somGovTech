#include "moga/render/vehicle_mesh.hpp"

#include <cmath>

namespace moga {
namespace {

void add_box(std::vector<Vertex>& verts, std::vector<unsigned>& idx, glm::vec3 center,
             glm::vec3 he, glm::vec3 /*tint*/) {
  auto mesh = make_box(he);
  // Rebuild via local face expand for composition
  const glm::vec3 n[6] = {{0, 0, 1}, {0, 0, -1}, {1, 0, 0}, {-1, 0, 0}, {0, 1, 0}, {0, -1, 0}};
  auto face = [&](glm::vec3 a, glm::vec3 b, glm::vec3 c, glm::vec3 d, glm::vec3 nn) {
    const unsigned base = static_cast<unsigned>(verts.size());
    verts.push_back({center + a, nn, {0, 0}});
    verts.push_back({center + b, nn, {1, 0}});
    verts.push_back({center + c, nn, {1, 1}});
    verts.push_back({center + d, nn, {0, 1}});
    idx.insert(idx.end(), {base, base + 1, base + 2, base, base + 2, base + 3});
  };
  face({-he.x, -he.y, he.z}, {he.x, -he.y, he.z}, {he.x, he.y, he.z}, {-he.x, he.y, he.z}, n[0]);
  face({he.x, -he.y, -he.z}, {-he.x, -he.y, -he.z}, {-he.x, he.y, -he.z}, {he.x, he.y, -he.z}, n[1]);
  face({he.x, -he.y, he.z}, {he.x, -he.y, -he.z}, {he.x, he.y, -he.z}, {he.x, he.y, he.z}, n[2]);
  face({-he.x, -he.y, -he.z}, {-he.x, -he.y, he.z}, {-he.x, he.y, he.z}, {-he.x, he.y, -he.z}, n[3]);
  face({-he.x, he.y, he.z}, {he.x, he.y, he.z}, {he.x, he.y, -he.z}, {-he.x, he.y, -he.z}, n[4]);
  face({-he.x, -he.y, -he.z}, {he.x, -he.y, -he.z}, {he.x, -he.y, he.z}, {-he.x, -he.y, he.z}, n[5]);
  (void)mesh;
}

void add_wheel(std::vector<Vertex>& verts, std::vector<unsigned>& idx, glm::vec3 c, float r,
               float w) {
  constexpr int seg = 14;
  for (int i = 0; i < seg; ++i) {
    const float a0 = (static_cast<float>(i) / seg) * 6.2831853f;
    const float a1 = (static_cast<float>(i + 1) / seg) * 6.2831853f;
    const glm::vec3 p0{c.x - w * 0.5f, c.y + std::sin(a0) * r, c.z + std::cos(a0) * r};
    const glm::vec3 p1{c.x + w * 0.5f, c.y + std::sin(a0) * r, c.z + std::cos(a0) * r};
    const glm::vec3 p2{c.x + w * 0.5f, c.y + std::sin(a1) * r, c.z + std::cos(a1) * r};
    const glm::vec3 p3{c.x - w * 0.5f, c.y + std::sin(a1) * r, c.z + std::cos(a1) * r};
    const glm::vec3 n = glm::normalize(glm::vec3{0.0f, std::sin((a0 + a1) * 0.5f), std::cos((a0 + a1) * 0.5f)});
    const unsigned b = static_cast<unsigned>(verts.size());
    verts.push_back({p0, n, {0, 0}});
    verts.push_back({p1, n, {1, 0}});
    verts.push_back({p2, n, {1, 1}});
    verts.push_back({p3, n, {0, 1}});
    idx.insert(idx.end(), {b, b + 1, b + 2, b, b + 2, b + 3});
  }
}

}  // namespace

Mesh build_vehicle_mesh(VehicleKind kind) {
  std::vector<Vertex> verts;
  std::vector<unsigned> idx;

  switch (kind) {
    case VehicleKind::Suv:
      add_box(verts, idx, {0, 0.55f, 0}, {0.95f, 0.42f, 2.15f}, {});
      add_box(verts, idx, {0, 1.15f, -0.1f}, {0.88f, 0.38f, 1.25f}, {});
      break;
    case VehicleKind::Pickup:
      add_box(verts, idx, {0, 0.5f, 0.55f}, {0.92f, 0.4f, 1.2f}, {});
      add_box(verts, idx, {0, 0.95f, 0.35f}, {0.85f, 0.32f, 0.7f}, {});
      add_box(verts, idx, {0, 0.7f, -1.2f}, {0.9f, 0.35f, 1.1f}, {});
      break;
    case VehicleKind::Minibus:
      add_box(verts, idx, {0, 1.05f, 0}, {1.1f, 0.95f, 3.2f}, {});
      break;
    case VehicleKind::Bajaj:
      add_box(verts, idx, {0, 0.7f, -0.1f}, {0.6f, 0.55f, 0.95f}, {});
      add_wheel(verts, idx, {0, 0.32f, 0.75f}, 0.28f, 0.12f);
      add_wheel(verts, idx, {-0.45f, 0.3f, -0.55f}, 0.28f, 0.12f);
      add_wheel(verts, idx, {0.45f, 0.3f, -0.55f}, 0.28f, 0.12f);
      return Mesh(verts, idx);
    case VehicleKind::Motorbike:
      add_box(verts, idx, {0, 0.55f, 0}, {0.22f, 0.28f, 0.85f}, {});
      add_wheel(verts, idx, {0, 0.3f, 0.55f}, 0.3f, 0.1f);
      add_wheel(verts, idx, {0, 0.3f, -0.55f}, 0.3f, 0.1f);
      return Mesh(verts, idx);
    case VehicleKind::Truck:
      add_box(verts, idx, {0, 0.85f, 1.4f}, {1.05f, 0.7f, 1.15f}, {});
      add_box(verts, idx, {0, 1.2f, -1.3f}, {1.1f, 1.0f, 2.0f}, {});
      break;
    case VehicleKind::Sedan:
    default:
      add_box(verts, idx, {0, 0.42f, 0}, {0.9f, 0.28f, 2.05f}, {});
      add_box(verts, idx, {0, 0.58f, 1.05f}, {0.86f, 0.14f, 0.65f}, {});
      add_box(verts, idx, {0, 0.55f, -1.2f}, {0.86f, 0.14f, 0.55f}, {});
      add_box(verts, idx, {0, 0.92f, -0.1f}, {0.8f, 0.28f, 1.0f}, {});
      break;
  }

  // Wheels for 4-wheelers
  add_wheel(verts, idx, {-0.82f, 0.32f, 1.2f}, 0.32f, 0.22f);
  add_wheel(verts, idx, {0.82f, 0.32f, 1.2f}, 0.32f, 0.22f);
  add_wheel(verts, idx, {-0.82f, 0.32f, -1.2f}, 0.32f, 0.22f);
  add_wheel(verts, idx, {0.82f, 0.32f, -1.2f}, 0.32f, 0.22f);

  // Rear plate quad (readable geometry target for tracker)
  add_box(verts, idx, {0, 0.4f, -2.08f}, {0.28f, 0.12f, 0.02f}, {});

  return Mesh(verts, idx);
}

}  // namespace moga
