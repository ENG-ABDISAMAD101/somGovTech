#pragma once
/** Minimal OpenGL 4.6 core loader via GLFW. No GLAD dependency. */

#if defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif

#include <cstddef>
#include <cstdint>

using GLenum = unsigned int;
using GLbitfield = unsigned int;
using GLuint = unsigned int;
using GLint = int;
using GLsizei = int;
using GLboolean = unsigned char;
using GLfloat = float;
using GLchar = char;
using GLsizeiptr = ptrdiff_t;
using GLintptr = ptrdiff_t;

#ifndef GL_FALSE
#define GL_FALSE 0
#define GL_TRUE 1
#define GL_COLOR_BUFFER_BIT 0x00004000
#define GL_DEPTH_BUFFER_BIT 0x00000100
#define GL_DEPTH_TEST 0x0B71
#define GL_CULL_FACE 0x0B44
#define GL_BLEND 0x0BE2
#define GL_SRC_ALPHA 0x0302
#define GL_ONE_MINUS_SRC_ALPHA 0x0303
#define GL_TRIANGLES 0x0004
#define GL_FLOAT 0x1406
#define GL_UNSIGNED_INT 0x1405
#define GL_ARRAY_BUFFER 0x8892
#define GL_ELEMENT_ARRAY_BUFFER 0x8893
#define GL_STATIC_DRAW 0x88E4
#define GL_DYNAMIC_DRAW 0x88E8
#define GL_VERTEX_SHADER 0x8B31
#define GL_FRAGMENT_SHADER 0x8B30
#define GL_COMPILE_STATUS 0x8B81
#define GL_LINK_STATUS 0x8B82
#define GL_INFO_LOG_LENGTH 0x8B84
#define GL_TEXTURE_2D 0x0DE1
#define GL_RGBA 0x1908
#define GL_UNSIGNED_BYTE 0x1401
#define GL_TEXTURE0 0x84C0
#define GL_FRAMEBUFFER 0x8D40
#define GL_COLOR_ATTACHMENT0 0x8CE0
#define GL_DEPTH_ATTACHMENT 0x8D00
#define GL_RENDERBUFFER 0x8D41
#define GL_DEPTH_COMPONENT24 0x81A6
#define GL_FRAMEBUFFER_COMPLETE 0x8CD5
#define GL_LINEAR 0x2601
#define GL_CLAMP_TO_EDGE 0x812F
#define GL_FRONT_AND_BACK 0x0408
#define GL_FILL 0x1B02
#define GL_LINE 0x1B01
#define GL_CCW 0x0901
#define GL_BACK 0x0405
#define GL_LEQUAL 0x0203
#define GL_LESS 0x0201
#define GL_TEXTURE_MIN_FILTER 0x2801
#define GL_TEXTURE_MAG_FILTER 0x2800
#define GL_TEXTURE_WRAP_S 0x2802
#define GL_TEXTURE_WRAP_T 0x2803
#define GL_RGB 0x1907
#endif

namespace moga::gl {

bool load_gl();

extern void (*Clear)(GLbitfield);
extern void (*ClearColor)(GLfloat, GLfloat, GLfloat, GLfloat);
extern void (*Enable)(GLenum);
extern void (*Disable)(GLenum);
extern void (*Viewport)(GLint, GLint, GLsizei, GLsizei);
extern void (*BlendFunc)(GLenum, GLenum);
extern void (*CullFace)(GLenum);
extern void (*FrontFace)(GLenum);
extern void (*PolygonMode)(GLenum, GLenum);
extern void (*DepthFunc)(GLenum);
extern void (*GenVertexArrays)(GLsizei, GLuint*);
extern void (*DeleteVertexArrays)(GLsizei, const GLuint*);
extern void (*BindVertexArray)(GLuint);
extern void (*GenBuffers)(GLsizei, GLuint*);
extern void (*DeleteBuffers)(GLsizei, const GLuint*);
extern void (*BindBuffer)(GLenum, GLuint);
extern void (*BufferData)(GLenum, GLsizeiptr, const void*, GLenum);
extern void (*EnableVertexAttribArray)(GLuint);
extern void (*VertexAttribPointer)(GLuint, GLint, GLenum, GLboolean, GLsizei, const void*);
extern void (*DrawElements)(GLenum, GLsizei, GLenum, const void*);
extern void (*DrawArrays)(GLenum, GLint, GLsizei);
extern GLuint (*CreateShader)(GLenum);
extern void (*ShaderSource)(GLuint, GLsizei, const GLchar* const*, const GLint*);
extern void (*CompileShader)(GLuint);
extern void (*GetShaderiv)(GLuint, GLenum, GLint*);
extern void (*GetShaderInfoLog)(GLuint, GLsizei, GLsizei*, GLchar*);
extern void (*DeleteShader)(GLuint);
extern GLuint (*CreateProgram)();
extern void (*AttachShader)(GLuint, GLuint);
extern void (*LinkProgram)(GLuint);
extern void (*GetProgramiv)(GLuint, GLenum, GLint*);
extern void (*GetProgramInfoLog)(GLuint, GLsizei, GLsizei*, GLchar*);
extern void (*UseProgram)(GLuint);
extern void (*DeleteProgram)(GLuint);
extern GLint (*GetUniformLocation)(GLuint, const GLchar*);
extern void (*Uniform1i)(GLint, GLint);
extern void (*Uniform1f)(GLint, GLfloat);
extern void (*Uniform2fv)(GLint, GLsizei, const GLfloat*);
extern void (*Uniform3fv)(GLint, GLsizei, const GLfloat*);
extern void (*Uniform4fv)(GLint, GLsizei, const GLfloat*);
extern void (*UniformMatrix4fv)(GLint, GLsizei, GLboolean, const GLfloat*);
extern void (*GenTextures)(GLsizei, GLuint*);
extern void (*DeleteTextures)(GLsizei, const GLuint*);
extern void (*BindTexture)(GLenum, GLuint);
extern void (*TexImage2D)(GLenum, GLint, GLint, GLsizei, GLsizei, GLint, GLenum, GLenum, const void*);
extern void (*TexParameteri)(GLenum, GLenum, GLint);
extern void (*ActiveTexture)(GLenum);
extern void (*GenFramebuffers)(GLsizei, GLuint*);
extern void (*BindFramebuffer)(GLenum, GLuint);
extern void (*FramebufferTexture2D)(GLenum, GLenum, GLenum, GLuint, GLint);
extern void (*GenRenderbuffers)(GLsizei, GLuint*);
extern void (*BindRenderbuffer)(GLenum, GLuint);
extern void (*RenderbufferStorage)(GLenum, GLenum, GLsizei, GLsizei);
extern void (*FramebufferRenderbuffer)(GLenum, GLenum, GLenum, GLuint);
extern GLenum (*CheckFramebufferStatus)(GLenum);
extern void (*DeleteFramebuffers)(GLsizei, const GLuint*);
extern void (*DeleteRenderbuffers)(GLsizei, const GLuint*);
extern void (*ReadPixels)(GLint, GLint, GLsizei, GLsizei, GLenum, GLenum, void*);

}  // namespace moga::gl
