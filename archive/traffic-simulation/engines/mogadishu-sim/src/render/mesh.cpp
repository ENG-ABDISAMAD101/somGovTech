#include "moga/render/mesh.hpp"
#include "moga/render/gl_loader.hpp"

#include <utility>

namespace moga {

Mesh::Mesh(const std::vector<Vertex>& vertices, const std::vector<unsigned>& indices) {
  index_count_ = static_cast<int>(indices.size());
  gl::GenVertexArrays(1, &vao_);
  gl::GenBuffers(1, &vbo_);
  gl::GenBuffers(1, &ebo_);
  gl::BindVertexArray(vao_);
  gl::BindBuffer(GL_ARRAY_BUFFER, vbo_);
  gl::BufferData(GL_ARRAY_BUFFER, static_cast<GLsizeiptr>(vertices.size() * sizeof(Vertex)),
                 vertices.data(), GL_STATIC_DRAW);
  gl::BindBuffer(GL_ELEMENT_ARRAY_BUFFER, ebo_);
  gl::BufferData(GL_ELEMENT_ARRAY_BUFFER, static_cast<GLsizeiptr>(indices.size() * sizeof(unsigned)),
                 indices.data(), GL_STATIC_DRAW);
  const GLsizei stride = sizeof(Vertex);
  gl::EnableVertexAttribArray(0);
  gl::VertexAttribPointer(0, 3, GL_FLOAT, GL_FALSE, stride, reinterpret_cast<void*>(0));
  gl::EnableVertexAttribArray(1);
  gl::VertexAttribPointer(1, 3, GL_FLOAT, GL_FALSE, stride, reinterpret_cast<void*>(sizeof(glm::vec3)));
  gl::EnableVertexAttribArray(2);
  gl::VertexAttribPointer(2, 2, GL_FLOAT, GL_FALSE, stride,
                          reinterpret_cast<void*>(sizeof(glm::vec3) * 2));
  gl::BindVertexArray(0);
}

Mesh::Mesh(Mesh&& other) noexcept { *this = std::move(other); }

Mesh& Mesh::operator=(Mesh&& other) noexcept {
  if (this != &other) {
    release();
    vao_ = other.vao_;
    vbo_ = other.vbo_;
    ebo_ = other.ebo_;
    index_count_ = other.index_count_;
    other.vao_ = other.vbo_ = other.ebo_ = 0;
    other.index_count_ = 0;
  }
  return *this;
}

Mesh::~Mesh() { release(); }

void Mesh::release() {
  if (vao_) gl::DeleteVertexArrays(1, &vao_);
  if (vbo_) gl::DeleteBuffers(1, &vbo_);
  if (ebo_) gl::DeleteBuffers(1, &ebo_);
  vao_ = vbo_ = ebo_ = 0;
  index_count_ = 0;
}

void Mesh::draw() const {
  if (!vao_) return;
  gl::BindVertexArray(vao_);
  gl::DrawElements(GL_TRIANGLES, index_count_, GL_UNSIGNED_INT, nullptr);
  gl::BindVertexArray(0);
}

Mesh make_ground_plane(float size, float uv_scale) {
  const float h = size * 0.5f;
  std::vector<Vertex> v = {
      {{-h, 0, -h}, {0, 1, 0}, {0, 0}},
      {{h, 0, -h}, {0, 1, 0}, {uv_scale, 0}},
      {{h, 0, h}, {0, 1, 0}, {uv_scale, uv_scale}},
      {{-h, 0, h}, {0, 1, 0}, {0, uv_scale}},
  };
  std::vector<unsigned> i = {0, 2, 1, 0, 3, 2};
  return Mesh(v, i);
}

Mesh make_box(const glm::vec3& he) {
  const glm::vec3 n[6] = {{0, 0, 1}, {0, 0, -1}, {1, 0, 0}, {-1, 0, 0}, {0, 1, 0}, {0, -1, 0}};
  std::vector<Vertex> verts;
  std::vector<unsigned> idx;
  auto face = [&](glm::vec3 a, glm::vec3 b, glm::vec3 c, glm::vec3 d, glm::vec3 nn) {
    const unsigned base = static_cast<unsigned>(verts.size());
    verts.push_back({a, nn, {0, 0}});
    verts.push_back({b, nn, {1, 0}});
    verts.push_back({c, nn, {1, 1}});
    verts.push_back({d, nn, {0, 1}});
    idx.insert(idx.end(), {base, base + 1, base + 2, base, base + 2, base + 3});
  };
  face({-he.x, -he.y, he.z}, {he.x, -he.y, he.z}, {he.x, he.y, he.z}, {-he.x, he.y, he.z}, n[0]);
  face({he.x, -he.y, -he.z}, {-he.x, -he.y, -he.z}, {-he.x, he.y, -he.z}, {he.x, he.y, -he.z}, n[1]);
  face({he.x, -he.y, he.z}, {he.x, -he.y, -he.z}, {he.x, he.y, -he.z}, {he.x, he.y, he.z}, n[2]);
  face({-he.x, -he.y, -he.z}, {-he.x, -he.y, he.z}, {-he.x, he.y, he.z}, {-he.x, he.y, -he.z}, n[3]);
  face({-he.x, he.y, he.z}, {he.x, he.y, he.z}, {he.x, he.y, -he.z}, {-he.x, he.y, -he.z}, n[4]);
  face({-he.x, -he.y, -he.z}, {he.x, -he.y, -he.z}, {he.x, -he.y, he.z}, {-he.x, -he.y, he.z}, n[5]);
  return Mesh(verts, idx);
}

}  // namespace moga
