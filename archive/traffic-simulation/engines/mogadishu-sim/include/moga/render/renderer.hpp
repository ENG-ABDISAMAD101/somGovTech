#pragma once
#include "moga/camera/cctv_camera.hpp"
#include "moga/map/road_network.hpp"
#include "moga/render/hud_lines.hpp"
#include "moga/render/mesh.hpp"
#include "moga/render/shader.hpp"
#include "moga/render/vehicle_mesh.hpp"
#include "moga/traffic/fleet.hpp"

#include <glm/mat4x4.hpp>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

namespace moga {

struct Detection;

struct DrawVehicle {
  glm::mat4 model{1.0f};
  VehicleKind kind = VehicleKind::Sedan;
  glm::vec3 color{0.2f};
  std::string plate;
  int track_id = -1;
};

class Renderer {
 public:
  bool init(int width, int height);
  void resize(int width, int height);
  void shutdown();

  void begin_frame(const CctvCamera& cam);
  void draw_world(const RoadNetwork& roads, const std::vector<Mesh>& buildings);
  void draw_vehicles(const std::vector<DrawVehicle>& vehicles);
  void draw_overlays(const CctvCamera& cam, const std::vector<Detection>& dets);
  void end_frame();

  /** Read back color buffer for plate pipeline (RGB8 bottom-up). */
  bool read_frame_rgb(std::vector<unsigned char>& out, int& w, int& h) const;

  int width() const { return width_; }
  int height() const { return height_; }

 private:
  int width_ = 0;
  int height_ = 0;
  Shader lit_;
  Shader overlay_;
  HudLines hud_;
  Mesh ground_;
  std::unordered_map<int, Mesh> vehicle_meshes_;
  unsigned fbo_ = 0;
  unsigned color_tex_ = 0;
  unsigned depth_rb_ = 0;
  bool use_fbo_ = false;

  void ensure_vehicle_mesh(VehicleKind kind);
  void create_fbo();
};

}  // namespace moga
