#include "moga/map/geo.hpp"

#include <cmath>

namespace moga {

glm::vec3 project_ll(double lon, double lat, const GeoOrigin& o) {
  const double x = (lon - o.lon0) * o.meters_per_deg_lon * std::cos(o.lat0 * 0.017453292519943295);
  const double z = -((lat - o.lat0) * o.meters_per_deg_lat);
  return {static_cast<float>(x), 0.0f, static_cast<float>(z)};
}

std::pair<double, double> unproject_xz(float x, float z, const GeoOrigin& o) {
  const double lon =
      o.lon0 + static_cast<double>(x) / (o.meters_per_deg_lon * std::cos(o.lat0 * 0.017453292519943295));
  const double lat = o.lat0 - static_cast<double>(z) / o.meters_per_deg_lat;
  return {lon, lat};
}

}  // namespace moga
