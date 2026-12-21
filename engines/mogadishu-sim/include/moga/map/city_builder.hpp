#pragma once
#include "moga/map/road_network.hpp"
#include "moga/render/mesh.hpp"
#include <vector>

namespace moga {

/** Procedural low/mid-rise blocks along corridors — Mogadishu look (sandy, walls).
 *  Flat ground only. */
std::vector<Mesh> build_corridor_buildings(const RoadNetwork& net, uint32_t seed = 0x4D0EAD15u);

}  // namespace moga
