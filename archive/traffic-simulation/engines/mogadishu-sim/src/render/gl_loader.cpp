#include "moga/render/gl_loader.hpp"

#include <GLFW/glfw3.h>
#include <cstring>

namespace moga::gl {

#define MOGA_GL_FN(ret, name, ...) ret (*name)(__VA_ARGS__) = nullptr;
MOGA_GL_FN(void, Clear, GLbitfield)
MOGA_GL_FN(void, ClearColor, GLfloat, GLfloat, GLfloat, GLfloat)
MOGA_GL_FN(void, Enable, GLenum)
MOGA_GL_FN(void, Disable, GLenum)
MOGA_GL_FN(void, Viewport, GLint, GLint, GLsizei, GLsizei)
MOGA_GL_FN(void, BlendFunc, GLenum, GLenum)
MOGA_GL_FN(void, CullFace, GLenum)
MOGA_GL_FN(void, FrontFace, GLenum)
MOGA_GL_FN(void, PolygonMode, GLenum, GLenum)
MOGA_GL_FN(void, DepthFunc, GLenum)
MOGA_GL_FN(void, GenVertexArrays, GLsizei, GLuint*)
MOGA_GL_FN(void, DeleteVertexArrays, GLsizei, const GLuint*)
MOGA_GL_FN(void, BindVertexArray, GLuint)
MOGA_GL_FN(void, GenBuffers, GLsizei, GLuint*)
MOGA_GL_FN(void, DeleteBuffers, GLsizei, const GLuint*)
MOGA_GL_FN(void, BindBuffer, GLenum, GLuint)
MOGA_GL_FN(void, BufferData, GLenum, GLsizeiptr, const void*, GLenum)
MOGA_GL_FN(void, EnableVertexAttribArray, GLuint)
MOGA_GL_FN(void, VertexAttribPointer, GLuint, GLint, GLenum, GLboolean, GLsizei, const void*)
MOGA_GL_FN(void, DrawElements, GLenum, GLsizei, GLenum, const void*)
MOGA_GL_FN(void, DrawArrays, GLenum, GLint, GLsizei)
MOGA_GL_FN(GLuint, CreateShader, GLenum)
MOGA_GL_FN(void, ShaderSource, GLuint, GLsizei, const GLchar* const*, const GLint*)
MOGA_GL_FN(void, CompileShader, GLuint)
MOGA_GL_FN(void, GetShaderiv, GLuint, GLenum, GLint*)
MOGA_GL_FN(void, GetShaderInfoLog, GLuint, GLsizei, GLsizei*, GLchar*)
MOGA_GL_FN(void, DeleteShader, GLuint)
MOGA_GL_FN(GLuint, CreateProgram)
MOGA_GL_FN(void, AttachShader, GLuint, GLuint)
MOGA_GL_FN(void, LinkProgram, GLuint)
MOGA_GL_FN(void, GetProgramiv, GLuint, GLenum, GLint*)
MOGA_GL_FN(void, GetProgramInfoLog, GLuint, GLsizei, GLsizei*, GLchar*)
MOGA_GL_FN(void, UseProgram, GLuint)
MOGA_GL_FN(void, DeleteProgram, GLuint)
MOGA_GL_FN(GLint, GetUniformLocation, GLuint, const GLchar*)
MOGA_GL_FN(void, Uniform1i, GLint, GLint)
MOGA_GL_FN(void, Uniform1f, GLint, GLfloat)
MOGA_GL_FN(void, Uniform2fv, GLint, GLsizei, const GLfloat*)
MOGA_GL_FN(void, Uniform3fv, GLint, GLsizei, const GLfloat*)
MOGA_GL_FN(void, Uniform4fv, GLint, GLsizei, const GLfloat*)
MOGA_GL_FN(void, UniformMatrix4fv, GLint, GLsizei, GLboolean, const GLfloat*)
MOGA_GL_FN(void, GenTextures, GLsizei, GLuint*)
MOGA_GL_FN(void, DeleteTextures, GLsizei, const GLuint*)
MOGA_GL_FN(void, BindTexture, GLenum, GLuint)
MOGA_GL_FN(void, TexImage2D, GLenum, GLint, GLint, GLsizei, GLsizei, GLint, GLenum, GLenum, const void*)
MOGA_GL_FN(void, TexParameteri, GLenum, GLenum, GLint)
MOGA_GL_FN(void, ActiveTexture, GLenum)
MOGA_GL_FN(void, GenFramebuffers, GLsizei, GLuint*)
MOGA_GL_FN(void, BindFramebuffer, GLenum, GLuint)
MOGA_GL_FN(void, FramebufferTexture2D, GLenum, GLenum, GLenum, GLuint, GLint)
MOGA_GL_FN(void, GenRenderbuffers, GLsizei, GLuint*)
MOGA_GL_FN(void, BindRenderbuffer, GLenum, GLuint)
MOGA_GL_FN(void, RenderbufferStorage, GLenum, GLenum, GLsizei, GLsizei)
MOGA_GL_FN(void, FramebufferRenderbuffer, GLenum, GLenum, GLenum, GLuint)
MOGA_GL_FN(GLenum, CheckFramebufferStatus, GLenum)
MOGA_GL_FN(void, DeleteFramebuffers, GLsizei, const GLuint*)
MOGA_GL_FN(void, DeleteRenderbuffers, GLsizei, const GLuint*)
MOGA_GL_FN(void, ReadPixels, GLint, GLint, GLsizei, GLsizei, GLenum, GLenum, void*)
#undef MOGA_GL_FN

static void* load(const char* name) {
  return reinterpret_cast<void*>(glfwGetProcAddress(name));
}

bool load_gl() {
#define LOAD(name)                                                          \
  do {                                                                      \
    name = reinterpret_cast<decltype(name)>(load("gl" #name));              \
    if (!name) return false;                                                \
  } while (0)

  LOAD(Clear);
  LOAD(ClearColor);
  LOAD(Enable);
  LOAD(Disable);
  LOAD(Viewport);
  LOAD(BlendFunc);
  LOAD(CullFace);
  LOAD(FrontFace);
  LOAD(PolygonMode);
  LOAD(DepthFunc);
  LOAD(GenVertexArrays);
  LOAD(DeleteVertexArrays);
  LOAD(BindVertexArray);
  LOAD(GenBuffers);
  LOAD(DeleteBuffers);
  LOAD(BindBuffer);
  LOAD(BufferData);
  LOAD(EnableVertexAttribArray);
  LOAD(VertexAttribPointer);
  LOAD(DrawElements);
  LOAD(DrawArrays);
  LOAD(CreateShader);
  LOAD(ShaderSource);
  LOAD(CompileShader);
  LOAD(GetShaderiv);
  LOAD(GetShaderInfoLog);
  LOAD(DeleteShader);
  LOAD(CreateProgram);
  LOAD(AttachShader);
  LOAD(LinkProgram);
  LOAD(GetProgramiv);
  LOAD(GetProgramInfoLog);
  LOAD(UseProgram);
  LOAD(DeleteProgram);
  LOAD(GetUniformLocation);
  LOAD(Uniform1i);
  LOAD(Uniform1f);
  LOAD(Uniform2fv);
  LOAD(Uniform3fv);
  LOAD(Uniform4fv);
  LOAD(UniformMatrix4fv);
  LOAD(GenTextures);
  LOAD(DeleteTextures);
  LOAD(BindTexture);
  LOAD(TexImage2D);
  LOAD(TexParameteri);
  LOAD(ActiveTexture);
  LOAD(GenFramebuffers);
  LOAD(BindFramebuffer);
  LOAD(FramebufferTexture2D);
  LOAD(GenRenderbuffers);
  LOAD(BindRenderbuffer);
  LOAD(RenderbufferStorage);
  LOAD(FramebufferRenderbuffer);
  LOAD(CheckFramebufferStatus);
  LOAD(DeleteFramebuffers);
  LOAD(DeleteRenderbuffers);
  LOAD(ReadPixels);
#undef LOAD
  return true;
}

}  // namespace moga::gl
