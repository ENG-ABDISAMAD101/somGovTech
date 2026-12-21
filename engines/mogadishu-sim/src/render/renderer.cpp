#include "moga/render/renderer.hpp"
#include "moga/core/log.hpp"
#include "moga/detect/plate_tracker.hpp"
#include "moga/render/gl_loader.hpp"

#include <glm/gtc/matrix_transform.hpp>
#include <algorithm>
#include <filesystem>
#include <string>

namespace moga {
namespace {

std::string asset(const char* rel) {
  namespace fs = std::filesystem;
  const fs::path a = fs::path(MOGA_ASSETS_DIR) / rel;
  if (fs::exists(a)) return a.string();
  return (fs::path("assets") / rel).string();
}

}  // namespace

bool Renderer::init(int width, int height) {
  width_ = width;
  height_ = height;
  if (!lit_.load_from_files(asset("shaders/lit.vert"), asset("shaders/lit.frag"))) {
    log_error("Failed to load lit shader");
    return false;
  }
  overlay_.load_from_files(asset("shaders/overlay.vert"), asset("shaders/overlay.frag"));
  hud_.init();
  ground_ = make_ground_plane(400.0f, 40.0f);
  gl::Enable(GL_DEPTH_TEST);
  gl::DepthFunc(GL_LEQUAL);
  gl::Enable(GL_CULL_FACE);
  gl::CullFace(GL_BACK);
  gl::FrontFace(GL_CCW);
  gl::Enable(GL_BLEND);
  gl::BlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
  use_fbo_ = false;
  log_info("Renderer ready");
  return true;
}

void Renderer::create_fbo() { use_fbo_ = false; }

void Renderer::resize(int width, int height) {
  width_ = std::max(width, 1);
  height_ = std::max(height, 1);
  gl::Viewport(0, 0, width_, height_);
}

void Renderer::shutdown() {
  hud_.shutdown();
  lit_.destroy();
  overlay_.destroy();
}

void Renderer::ensure_vehicle_mesh(VehicleKind kind) {
  const int k = static_cast<int>(kind);
  if (vehicle_meshes_.count(k)) return;
  vehicle_meshes_.emplace(k, build_vehicle_mesh(kind));
}

void Renderer::begin_frame(const CctvCamera& cam) {
  gl::Viewport(0, 0, width_, height_);
  gl::ClearColor(0.62f, 0.70f, 0.78f, 1.0f);
  gl::Clear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);

  const float aspect = static_cast<float>(width_) / static_cast<float>(std::max(height_, 1));
  lit_.use();
  lit_.set_mat4("uView", cam.view());
  lit_.set_mat4("uProj", cam.proj(aspect));
  lit_.set_vec3("uCamPos", cam.eye());
  lit_.set_vec2("uResolution", {static_cast<float>(width_), static_cast<float>(height_)});
  lit_.set_float("uTime", 0.0f);
  lit_.set_float("uVignette", cam.config().vignette);
  lit_.set_float("uNoise", cam.config().noise);
  lit_.set_float("uBarrelK1", cam.config().barrel_k1);
}

void Renderer::draw_world(const RoadNetwork& roads, const std::vector<Mesh>& buildings) {
  lit_.use();
  const glm::vec3 light_dir = glm::normalize(glm::vec3{-0.35f, -1.0f, -0.25f});
  lit_.set_vec3("uLightDir", light_dir);
  lit_.set_vec3("uLightColor", {1.05f, 0.98f, 0.88f});

  lit_.set_float("uRoughness", 0.9f);
  lit_.set_float("uMetallic", 0.02f);
  lit_.set_vec3("uAlbedo", {0.55f, 0.48f, 0.36f});
  lit_.set_mat4("uModel", glm::mat4(1.0f));
  ground_.draw();

  lit_.set_vec3("uAlbedo", {0.12f, 0.13f, 0.15f});
  lit_.set_float("uRoughness", 0.95f);
  roads.road_mesh().draw();

  lit_.set_vec3("uAlbedo", {0.72f, 0.64f, 0.52f});
  lit_.set_float("uRoughness", 0.78f);
  for (const auto& b : buildings) b.draw();
}

void Renderer::draw_vehicles(const std::vector<DrawVehicle>& vehicles) {
  lit_.use();
  lit_.set_float("uRoughness", 0.28f);
  lit_.set_float("uMetallic", 0.65f);
  for (const auto& v : vehicles) {
    ensure_vehicle_mesh(v.kind);
    lit_.set_vec3("uAlbedo", v.color);
    lit_.set_mat4("uModel", v.model);
    vehicle_meshes_.at(static_cast<int>(v.kind)).draw();
  }
}

void Renderer::draw_overlays(const CctvCamera&, const std::vector<Detection>& dets) {
  hud_.clear();
  const float w = static_cast<float>(std::max(width_, 1));
  const float h = static_cast<float>(std::max(height_, 1));
  auto to_ndc = [&](float px, float py) {
    return glm::vec2{px / w * 2.0f - 1.0f, 1.0f - py / h * 2.0f};
  };
  for (const auto& d : dets) {
    glm::vec3 col{0.25f, 0.95f, 0.45f};
    if (d.confidence < 0.4f) col = {0.35f, 0.85f, 1.0f};
    else if (!d.plate_readable) col = {0.95f, 0.85f, 0.2f};
    else if (d.track_id % 5 == 1) col = {0.95f, 0.25f, 0.3f};
    else if (d.track_id % 5 == 3) col = {0.95f, 0.35f, 0.75f};
    const auto a = to_ndc(d.x, d.y);
    const auto b = to_ndc(d.x + d.w, d.y + d.h);
    hud_.add_rect_ndc(a.x, a.y, b.x, b.y, col);
    if (d.plate_readable) {
      const auto p0 = to_ndc(d.plate_x, d.plate_y);
      const auto p1 = to_ndc(d.plate_x + d.plate_w, d.plate_y + d.plate_h);
      hud_.add_rect_ndc(p0.x, p0.y, p1.x, p1.y, {1.0f, 1.0f, 1.0f});
    }
  }
  hud_.draw();
}

void Renderer::end_frame() {}

bool Renderer::read_frame_rgb(std::vector<unsigned char>& out, int& w, int& h) const {
  w = width_;
  h = height_;
  out.resize(static_cast<size_t>(w * h * 3));
  gl::ReadPixels(0, 0, w, h, GL_RGB, GL_UNSIGNED_BYTE, out.data());
  return true;
}

}  // namespace moga
