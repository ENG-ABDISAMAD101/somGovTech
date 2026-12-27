#pragma once
#include <glm/glm.hpp>
#include <string>
#include <utility>
#include <vector>

namespace moga {

/** Mogadishu local ENU-ish flat projection (meters). No slope / height field. */
struct GeoOrigin {
  double lon0 = 45.3182;
  double lat0 = 2.0469;
  double meters_per_deg_lon = 111320.0 * 0.9992;  // cos(lat0) approx
  double meters_per_deg_lat = 110540.0;
};

inline GeoOrigin mogadishu_origin() { return {}; }

glm::vec3 project_ll(double lon, double lat, const GeoOrigin& o = mogadishu_origin());
std::pair<double, double> unproject_xz(float x, float z, const GeoOrigin& o = mogadishu_origin());

struct PolylineLL {
  std::string id;
  std::string name;
  std::string district;
  std::vector<glm::dvec2> lonlat;  // x=lon y=lat
};

}  // namespace moga
