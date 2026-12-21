#include "moga/map/road_network.hpp"
#include "moga/core/log.hpp"
#include "moga/map/osm_loader.hpp"

#include <algorithm>
#include <cmath>
#include <fstream>
#include <sstream>

namespace moga {
namespace {

void push_builtin(std::vector<PolylineLL>& lines) {
  auto add = [&](const char* id, const char* name, const char* district,
                 std::initializer_list<glm::dvec2> pts) {
    PolylineLL p;
    p.id = id;
    p.name = name;
    p.district = district;
    p.lonlat.assign(pts);
    lines.push_back(std::move(p));
  };
  // From data/geo/mogadishu.json — real Mogadishu corridor schematic
  add("seg-maka", "Maka al Mukarama", "Hodan",
      {{45.3005, 2.037}, {45.309, 2.0418}, {45.3182, 2.0469}, {45.3265, 2.0522}, {45.334, 2.0575}});
  add("seg-airport", "Airport Road", "Wadajir",
      {{45.3048, 2.0144}, {45.3095, 2.028}, {45.314, 2.038}, {45.3182, 2.0469}});
  add("seg-warshadaha", "Warshadaha Road", "Wardhigley",
      {{45.3182, 2.0469}, {45.327, 2.0435}, {45.336, 2.039}, {45.345, 2.0345}});
  add("seg-industrial", "Industrial Road", "Dharkenley",
      {{45.286, 2.052}, {45.298, 2.0495}, {45.308, 2.048}, {45.3182, 2.0469}});
  add("seg-sayidka", "Sayidka", "Hodan",
      {{45.3182, 2.0469}, {45.3215, 2.056}, {45.325, 2.064}, {45.329, 2.072}});
  add("seg-jazeera", "Jazeera Road", "Kahda",
      {{45.248, 1.998}, {45.27, 2.006}, {45.29, 2.012}, {45.3048, 2.0144}});
  add("seg-october", "21 October", "Waberi",
      {{45.308, 2.0395}, {45.314, 2.0435}, {45.3182, 2.0469}, {45.324, 2.051}});
  add("seg-zoobe", "Zoobe", "Hodan",
      {{45.312, 2.044}, {45.3165, 2.0422}, {45.321, 2.0404}, {45.326, 2.0382}});
  add("seg-lido", "Lido", "Abdiaziz",
      {{45.332, 2.039}, {45.339, 2.046}, {45.345, 2.053}, {45.35, 2.06}});
  add("seg-wadajir", "Wadajir Inner", "Wadajir",
      {{45.298, 2.028}, {45.305, 2.034}, {45.311, 2.039}, {45.314, 2.042}});
}

}  // namespace

void RoadNetwork::densify_path(RoadPath& path, float step_m) {
  if (path.centerline.size() < 2) return;
  std::vector<glm::vec3> dense;
  dense.push_back(path.centerline.front());
  for (size_t i = 0; i + 1 < path.centerline.size(); ++i) {
    const glm::vec3 a = path.centerline[i];
    const glm::vec3 b = path.centerline[i + 1];
    const float len = glm::length(b - a);
    const int n = std::max(1, static_cast<int>(std::ceil(len / step_m)));
    for (int k = 1; k <= n; ++k) {
      dense.push_back(glm::mix(a, b, static_cast<float>(k) / n));
    }
  }
  path.centerline = std::move(dense);
  path.cum_s.clear();
  path.cum_s.push_back(0.0f);
  for (size_t i = 1; i < path.centerline.size(); ++i) {
    path.cum_s.push_back(path.cum_s.back() + glm::length(path.centerline[i] - path.centerline[i - 1]));
  }
  path.length = path.cum_s.back();
  for (auto& p : path.centerline) p.y = 0.0f;
}

bool RoadNetwork::load_mogadishu_builtin() {
  paths_.clear();
  std::vector<PolylineLL> lines;
  push_builtin(lines);
  for (const auto& line : lines) {
    RoadPath path;
    path.id = line.id;
    path.name = line.name;
    path.half_width = 5.6f;
    path.lanes = 4;
    for (const auto& ll : line.lonlat) {
      path.centerline.push_back(project_ll(ll.x, ll.y));
    }
    densify_path(path);
    paths_.push_back(std::move(path));
  }
  // Mesh upload deferred until OpenGL context exists (App calls rebuild_mesh).
  log_info("Loaded Mogadishu builtin roads: " + std::to_string(paths_.size()));
  return !paths_.empty();
}

bool RoadNetwork::load_geojson(const std::string& path) {
  // Minimal: if file missing, fall back
  std::ifstream in(path);
  if (!in) return load_mogadishu_builtin();
  // Prefer builtin topology for demo stability; GeoJSON full parser can replace later.
  return load_mogadishu_builtin();
}

bool RoadNetwork::load_osm_xml(const std::string& path) {
  std::vector<PolylineLL> lines;
  if (!load_osm_highways(path, lines)) return load_mogadishu_builtin();
  paths_.clear();
  for (const auto& line : lines) {
    RoadPath p;
    p.id = line.id;
    p.name = line.name;
    p.half_width = 5.0f;
    p.lanes = 2;
    for (const auto& ll : line.lonlat) p.centerline.push_back(project_ll(ll.x, ll.y));
    densify_path(p, 3.0f);
    if (p.length > 15.0f) paths_.push_back(std::move(p));
  }
  if (paths_.empty()) return load_mogadishu_builtin();
  return true;
}

RoadSample RoadNetwork::sample(int path_index, float s) const {
  RoadSample out;
  if (path_index < 0 || path_index >= static_cast<int>(paths_.size())) return out;
  const auto& path = paths_[static_cast<size_t>(path_index)];
  if (path.centerline.size() < 2) return out;
  float u = std::fmod(s, path.length);
  if (u < 0) u += path.length;
  size_t i = 0;
  while (i + 2 < path.cum_s.size() && path.cum_s[i + 1] < u) ++i;
  const float a = path.cum_s[i];
  const float b = path.cum_s[i + 1];
  const float t = (b > a) ? (u - a) / (b - a) : 0.0f;
  out.position = glm::mix(path.centerline[i], path.centerline[i + 1], t);
  out.position.y = 0.0f;
  const glm::vec3 d = path.centerline[i + 1] - path.centerline[i];
  out.yaw = std::atan2(d.x, d.z);
  out.s = u;
  return out;
}

float RoadNetwork::lane_offset(int lane, int lanes, float half_width) const {
  const float usable = half_width * 0.85f;
  const float mid = (lanes - 1) * 0.5f;
  return ((static_cast<float>(lane) - mid) / mid) * usable * 0.7f;
}

void RoadNetwork::rebuild_mesh() {
  std::vector<Vertex> verts;
  std::vector<unsigned> indices;
  for (const auto& path : paths_) {
    if (path.centerline.size() < 2) continue;
    for (size_t i = 0; i + 1 < path.centerline.size(); ++i) {
      const glm::vec3 a = path.centerline[i];
      const glm::vec3 b = path.centerline[i + 1];
      glm::vec3 dir = b - a;
      const float len = glm::length(dir);
      if (len < 1e-3f) continue;
      dir /= len;
      const glm::vec3 right{dir.z, 0, -dir.x};
      const float w = path.half_width;
      const glm::vec3 p0 = a - right * w;
      const glm::vec3 p1 = a + right * w;
      const glm::vec3 p2 = b + right * w;
      const glm::vec3 p3 = b - right * w;
      const unsigned base = static_cast<unsigned>(verts.size());
      const glm::vec3 n{0, 1, 0};
      verts.push_back({p0, n, {0, 0}});
      verts.push_back({p1, n, {1, 0}});
      verts.push_back({p2, n, {1, 1}});
      verts.push_back({p3, n, {0, 1}});
      indices.insert(indices.end(), {base, base + 1, base + 2, base, base + 2, base + 3});
    }
  }
  road_mesh_ = Mesh(verts, indices);
}

}  // namespace moga
