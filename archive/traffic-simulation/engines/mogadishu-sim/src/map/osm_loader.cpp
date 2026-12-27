#include "moga/map/osm_loader.hpp"
#include "moga/core/log.hpp"

#include <fstream>
#include <regex>
#include <sstream>
#include <unordered_map>

namespace moga {

bool load_osm_highways(const std::string& path, std::vector<PolylineLL>& out) {
  std::ifstream in(path);
  if (!in) {
    log_warn("OSM file not found: " + path);
    return false;
  }
  std::stringstream buffer;
  buffer << in.rdbuf();
  const std::string xml = buffer.str();

  std::unordered_map<long long, glm::dvec2> nodes;
  std::regex node_re(R"(<node\s+id=\"(-?\d+)\"[^>]*lat=\"([0-9.\-]+)\"[^>]*lon=\"([0-9.\-]+)\")");
  for (std::sregex_iterator it(xml.begin(), xml.end(), node_re), end; it != end; ++it) {
    const long long id = std::stoll((*it)[1].str());
    const double lat = std::stod((*it)[2].str());
    const double lon = std::stod((*it)[3].str());
    nodes[id] = {lon, lat};
  }

  // Split ways roughly
  std::regex way_re(R"(<way\s+id=\"(-?\d+)\"[\s\S]*?</way>)");
  std::regex nd_re(R"(<nd\s+ref=\"(-?\d+)\")");
  std::regex hw_re(R"(k=\"highway\"\s+v=\"([^\"]+)\")");

  int count = 0;
  for (std::sregex_iterator it(xml.begin(), xml.end(), way_re), end; it != end; ++it) {
    const std::string way = (*it)[0].str();
    std::smatch hm;
    if (!std::regex_search(way, hm, hw_re)) continue;
    const std::string hw = hm[1].str();
    if (hw == "footway" || hw == "path" || hw == "steps" || hw == "cycleway") continue;

    PolylineLL pl;
    pl.id = "osm-" + (*it)[1].str();
    pl.name = hw;
    for (std::sregex_iterator nd(way.begin(), way.end(), nd_re), ndend; nd != ndend; ++nd) {
      const long long ref = std::stoll((*nd)[1].str());
      auto n = nodes.find(ref);
      if (n != nodes.end()) pl.lonlat.push_back(n->second);
    }
    if (pl.lonlat.size() >= 2) {
      out.push_back(std::move(pl));
      ++count;
    }
  }
  log_info("OSM highways loaded: " + std::to_string(count));
  return count > 0;
}

}  // namespace moga
