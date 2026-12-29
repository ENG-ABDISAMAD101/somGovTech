#pragma once
#include "moga/map/geo.hpp"
#include <string>
#include <vector>

namespace moga {

/** Minimal OSM XML highway extractor (no libosmium required).
 *  Honest limitation: does not parse relations/turn restrictions;
 *  use osmium offline to produce a filtered .osm for Mogadishu bbox. */
bool load_osm_highways(const std::string& path, std::vector<PolylineLL>& out);

}  // namespace moga
