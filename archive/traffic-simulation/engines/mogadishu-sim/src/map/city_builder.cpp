#include "moga/map/city_builder.hpp"

#include <algorithm>
#include <random>

namespace moga {

std::vector<Mesh> build_corridor_buildings(const RoadNetwork& net, uint32_t seed) {
  std::vector<Mesh> out;
  std::mt19937 rng(seed);
  std::uniform_real_distribution<float> U(0.f, 1.f);

  for (const auto& path : net.paths()) {
    for (size_t i = 0; i + 1 < path.centerline.size(); i += 3) {
      const glm::vec3 a = path.centerline[i];
      const glm::vec3 b = path.centerline[std::min(i + 1, path.centerline.size() - 1)];
      glm::vec3 dir = b - a;
      if (glm::length(dir) < 0.1f) continue;
      dir = glm::normalize(dir);
      const glm::vec3 right{dir.z, 0, -dir.x};
      for (int side : {-1, 1}) {
        const float setback = path.half_width + 3.0f + U(rng) * 2.0f;
        const glm::vec3 c = a + right * (setback * static_cast<float>(side));
        const float w = 2.0f + U(rng) * 4.0f;
        const float d = 2.0f + U(rng) * 4.0f;
        // Mogadishu: mostly low/mid-rise, not Manhattan towers
        const float h = 3.5f + U(rng) * 14.0f;
        auto box = make_box({w * 0.5f, h * 0.5f, d * 0.5f});
        // Bake translation into a new mesh by rebuilding — simple approach: store as positioned draw later.
        // For now emit axis-aligned boxes at origin and bake via separate draw list in renderer.
        // We encode position in a thin wrapper mesh by offsetting vertices:
        std::vector<Vertex> verts;
        std::vector<unsigned> idx;
        // Expand a translated box
        const glm::vec3 he{w * 0.5f, h * 0.5f, d * 0.5f};
        const glm::vec3 center = c + glm::vec3{0, h * 0.5f, 0};
        auto face = [&](glm::vec3 a0, glm::vec3 b0, glm::vec3 c0, glm::vec3 d0, glm::vec3 n) {
          const unsigned base = static_cast<unsigned>(verts.size());
          verts.push_back({center + a0, n, {0, 0}});
          verts.push_back({center + b0, n, {1, 0}});
          verts.push_back({center + c0, n, {1, 1}});
          verts.push_back({center + d0, n, {0, 1}});
          idx.insert(idx.end(), {base, base + 1, base + 2, base, base + 2, base + 3});
        };
        const glm::vec3 n[6] = {{0, 0, 1}, {0, 0, -1}, {1, 0, 0}, {-1, 0, 0}, {0, 1, 0}, {0, -1, 0}};
        face({-he.x, -he.y, he.z}, {he.x, -he.y, he.z}, {he.x, he.y, he.z}, {-he.x, he.y, he.z}, n[0]);
        face({he.x, -he.y, -he.z}, {-he.x, -he.y, -he.z}, {-he.x, he.y, -he.z}, {he.x, he.y, -he.z}, n[1]);
        face({he.x, -he.y, he.z}, {he.x, -he.y, -he.z}, {he.x, he.y, -he.z}, {he.x, he.y, he.z}, n[2]);
        face({-he.x, -he.y, -he.z}, {-he.x, -he.y, he.z}, {-he.x, he.y, he.z}, {-he.x, he.y, -he.z}, n[3]);
        face({-he.x, he.y, he.z}, {he.x, he.y, he.z}, {he.x, he.y, -he.z}, {-he.x, he.y, -he.z}, n[4]);
        face({-he.x, -he.y, -he.z}, {he.x, -he.y, -he.z}, {he.x, -he.y, he.z}, {-he.x, -he.y, he.z}, n[5]);
        out.emplace_back(verts, idx);
        (void)box;
      }
    }
  }
  // Cap for performance
  if (out.size() > 400) out.resize(400);
  return out;
}

}  // namespace moga
