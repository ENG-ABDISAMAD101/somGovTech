#include "moga/render/shader.hpp"
#include "moga/core/log.hpp"
#include "moga/render/gl_loader.hpp"

#include <algorithm>
#include <fstream>
#include <sstream>
#include <vector>

namespace moga {
namespace {

std::string read_file(const std::string& path) {
  std::ifstream in(path, std::ios::binary);
  if (!in) return {};
  std::ostringstream ss;
  ss << in.rdbuf();
  return ss.str();
}

unsigned compile(GLenum type, std::string_view src) {
  const unsigned sh = gl::CreateShader(type);
  const char* c = src.data();
  const GLint len = static_cast<GLint>(src.size());
  gl::ShaderSource(sh, 1, &c, &len);
  gl::CompileShader(sh);
  GLint ok = 0;
  gl::GetShaderiv(sh, GL_COMPILE_STATUS, &ok);
  if (!ok) {
    GLint n = 0;
    gl::GetShaderiv(sh, GL_INFO_LOG_LENGTH, &n);
    std::vector<char> log(static_cast<size_t>(std::max(n, 1)));
    gl::GetShaderInfoLog(sh, n, nullptr, log.data());
    log_error(log.data());
    gl::DeleteShader(sh);
    return 0;
  }
  return sh;
}

}  // namespace

bool Shader::load_from_source(std::string_view vert, std::string_view frag) {
  destroy();
  const unsigned vs = compile(GL_VERTEX_SHADER, vert);
  const unsigned fs = compile(GL_FRAGMENT_SHADER, frag);
  if (!vs || !fs) {
    if (vs) gl::DeleteShader(vs);
    if (fs) gl::DeleteShader(fs);
    return false;
  }
  program_ = gl::CreateProgram();
  gl::AttachShader(program_, vs);
  gl::AttachShader(program_, fs);
  gl::LinkProgram(program_);
  gl::DeleteShader(vs);
  gl::DeleteShader(fs);
  GLint ok = 0;
  gl::GetProgramiv(program_, GL_LINK_STATUS, &ok);
  if (!ok) {
    GLint n = 0;
    gl::GetProgramiv(program_, GL_INFO_LOG_LENGTH, &n);
    std::vector<char> log(static_cast<size_t>(std::max(n, 1)));
    gl::GetProgramInfoLog(program_, n, nullptr, log.data());
    log_error(log.data());
    destroy();
    return false;
  }
  return true;
}

bool Shader::load_from_files(const std::string& vert_path, const std::string& frag_path) {
  const auto v = read_file(vert_path);
  const auto f = read_file(frag_path);
  if (v.empty() || f.empty()) {
    log_error("Shader file missing");
    return false;
  }
  return load_from_source(v, f);
}

void Shader::use() const { gl::UseProgram(program_); }

void Shader::destroy() {
  if (program_) {
    gl::DeleteProgram(program_);
    program_ = 0;
  }
}

void Shader::set_mat4(const char* name, const glm::mat4& m) const {
  gl::UniformMatrix4fv(gl::GetUniformLocation(program_, name), 1, GL_FALSE, &m[0][0]);
}
void Shader::set_vec3(const char* name, const glm::vec3& v) const {
  gl::Uniform3fv(gl::GetUniformLocation(program_, name), 1, &v.x);
}
void Shader::set_vec2(const char* name, const glm::vec2& v) const {
  gl::Uniform2fv(gl::GetUniformLocation(program_, name), 1, &v.x);
}
void Shader::set_float(const char* name, float v) const {
  gl::Uniform1f(gl::GetUniformLocation(program_, name), v);
}
void Shader::set_int(const char* name, int v) const {
  gl::Uniform1i(gl::GetUniformLocation(program_, name), v);
}

}  // namespace moga
