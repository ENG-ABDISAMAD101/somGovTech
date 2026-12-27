#pragma once
#include "moga/map/geo.hpp"
#include "moga/render/mesh.hpp"

#include <glm/glm.hpp>
#include <string>
#include <vector>

namespace moga {

struct RoadSample {
  glm::vec3 position{0.0f};  // y always 0 (flat city)
  float yaw = 0.0f;
  float s = 0.0f;
};

struct RoadPath {
  std::string id;
  std::string name;
  float length = 0.0f;
  float half_width = 5.5f;
  int lanes = 4;
  std::vector<glm::vec3> centerline;  // densified, y=0
  std::vector<float> cum_s;
};

class RoadNetwork {
 public:
  bool load_mogadishu_builtin();
  bool load_geojson(const std::string& path);
  bool load_osm_xml(const std::string& path);

  const std::vector<RoadPath>& paths() const { return paths_; }
  const Mesh& road_mesh() const { return road_mesh_; }
  Mesh& road_mesh() { return road_mesh_; }

  RoadSample sample(int path_index, float s) const;
  float lane_offset(int lane, int lanes, float half_width) const;

  void rebuild_mesh();

 private:
  std::vector<RoadPath> paths_;
  Mesh road_mesh_;
  void densify_path(RoadPath& path, float step_m = 2.0f);
};

}  // namespace moga
