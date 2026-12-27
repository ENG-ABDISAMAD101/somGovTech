#include "moga/render/hud_lines.hpp"
#include "moga/render/gl_loader.hpp"

#include <vector>

namespace moga {

void HudLines::init() {
  if (vao_) return;
  gl::GenVertexArrays(1, &vao_);
  gl::GenBuffers(1, &vbo_);
  const char* vert = R"(#version 460 core
layout(location=0) in vec2 aPos;
layout(location=1) in vec3 aCol;
out vec3 vCol;
void main(){ vCol=aCol; gl_Position=vec4(aPos,0.0,1.0); })";
  const char* frag = R"(#version 460 core
in vec3 vCol; out vec4 FragColor;
void main(){ FragColor=vec4(vCol,0.95); })";
  shader_.load_from_source(vert, frag);
}

void HudLines::shutdown() {
  if (vao_) gl::DeleteVertexArrays(1, &vao_);
  if (vbo_) gl::DeleteBuffers(1, &vbo_);
  vao_ = vbo_ = 0;
  shader_.destroy();
}

void HudLines::clear() { verts_.clear(); }

void HudLines::add_rect_ndc(float x0, float y0, float x1, float y1, const glm::vec3& color) {
  auto push = [&](float x, float y) {
    verts_.push_back(x);
    verts_.push_back(y);
    verts_.push_back(color.r);
    verts_.push_back(color.g);
    verts_.push_back(color.b);
  };
  // 4 edges as line segments (drawn as thin triangles later via GL_LINES if available)
  // Using triangle strips for 4 thin quads is heavy; emit 8 vertices for 4 lines via degenerate approach:
  push(x0, y0); push(x1, y0);
  push(x1, y0); push(x1, y1);
  push(x1, y1); push(x0, y1);
  push(x0, y1); push(x0, y0);
}

void HudLines::draw() {
  if (!vao_ || verts_.empty() || !shader_.id()) return;
  // Upload as interleaved pos2+col3 and draw with GL_LINES — need DrawArrays + LINES enum
  // Fallback: skip if DrawArrays missing (we have it).
  gl::BindVertexArray(vao_);
  gl::BindBuffer(GL_ARRAY_BUFFER, vbo_);
  gl::BufferData(GL_ARRAY_BUFFER, static_cast<GLsizeiptr>(verts_.size() * sizeof(float)), verts_.data(),
                 GL_DYNAMIC_DRAW);
  gl::EnableVertexAttribArray(0);
  gl::VertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 5 * sizeof(float), reinterpret_cast<void*>(0));
  gl::EnableVertexAttribArray(1);
  gl::VertexAttribPointer(1, 3, GL_FLOAT, GL_FALSE, 5 * sizeof(float),
                          reinterpret_cast<void*>(2 * sizeof(float)));
  shader_.use();
  // GL_LINES = 0x0001
  gl::Disable(GL_DEPTH_TEST);
  gl::DrawArrays(0x0001, 0, static_cast<GLsizei>(verts_.size() / 5));
  gl::Enable(GL_DEPTH_TEST);
  gl::BindVertexArray(0);
}

}  // namespace moga
