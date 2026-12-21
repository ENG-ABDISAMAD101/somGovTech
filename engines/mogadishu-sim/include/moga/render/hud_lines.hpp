#pragma once
#include "moga/render/shader.hpp"
#include <glm/vec3.hpp>
#include <vector>

namespace moga {

/** Lightweight NDC line HUD for CCTV detection boxes (no text atlas). */
class HudLines {
 public:
  void init();
  void shutdown();
  void clear();
  void add_rect_ndc(float x0, float y0, float x1, float y1, const glm::vec3& color);
  void draw();

 private:
  unsigned vao_ = 0;
  unsigned vbo_ = 0;
  Shader shader_;
  std::vector<float> verts_;
};

}  // namespace moga
