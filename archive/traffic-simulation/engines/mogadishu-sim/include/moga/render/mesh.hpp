#pragma once
#include <glm/glm.hpp>
#include <vector>

namespace moga {

struct Vertex {
  glm::vec3 position;
  glm::vec3 normal;
  glm::vec2 uv;
};

class Mesh {
 public:
  Mesh() = default;
  Mesh(const std::vector<Vertex>& vertices, const std::vector<unsigned>& indices);
  Mesh(Mesh&& other) noexcept;
  Mesh& operator=(Mesh&& other) noexcept;
  Mesh(const Mesh&) = delete;
  Mesh& operator=(const Mesh&) = delete;
  ~Mesh();

  void draw() const;
  bool valid() const { return vao_ != 0; }

 private:
  void release();
  unsigned vao_ = 0;
  unsigned vbo_ = 0;
  unsigned ebo_ = 0;
  int index_count_ = 0;
};

Mesh make_ground_plane(float size, float uv_scale);
Mesh make_box(const glm::vec3& half_extents);

}  // namespace moga
