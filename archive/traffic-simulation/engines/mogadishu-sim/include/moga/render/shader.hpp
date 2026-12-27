#pragma once
#include <glm/mat4x4.hpp>
#include <glm/vec2.hpp>
#include <glm/vec3.hpp>
#include <string>
#include <string_view>

namespace moga {

class Shader {
 public:
  Shader() = default;
  bool load_from_source(std::string_view vert, std::string_view frag);
  bool load_from_files(const std::string& vert_path, const std::string& frag_path);
  void use() const;
  void destroy();

  void set_mat4(const char* name, const glm::mat4& m) const;
  void set_vec3(const char* name, const glm::vec3& v) const;
  void set_vec2(const char* name, const glm::vec2& v) const;
  void set_float(const char* name, float v) const;
  void set_int(const char* name, int v) const;

  unsigned id() const { return program_; }

 private:
  unsigned program_ = 0;
};

}  // namespace moga
