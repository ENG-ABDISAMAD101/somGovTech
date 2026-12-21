#include "moga/core/window.hpp"
#include "moga/core/log.hpp"
#include "moga/render/gl_loader.hpp"

#include <GLFW/glfw3.h>
#include <stdexcept>

namespace moga {

Window::Window(const WindowConfig& cfg) : width_(cfg.width), height_(cfg.height) {
  if (!glfwInit()) {
    throw std::runtime_error("glfwInit failed");
  }
  glfwWindowHint(GLFW_CONTEXT_VERSION_MAJOR, 4);
  glfwWindowHint(GLFW_CONTEXT_VERSION_MINOR, 6);
  glfwWindowHint(GLFW_OPENGL_PROFILE, GLFW_OPENGL_CORE_PROFILE);
  glfwWindowHint(GLFW_SAMPLES, 4);

  window_ = glfwCreateWindow(width_, height_, cfg.title.c_str(), nullptr, nullptr);
  if (!window_) {
    glfwTerminate();
    throw std::runtime_error("glfwCreateWindow failed — need OpenGL 4.6");
  }
  glfwMakeContextCurrent(window_);
  glfwSwapInterval(cfg.vsync ? 1 : 0);

  if (!gl::load_gl()) {
    throw std::runtime_error("OpenGL function load failed");
  }
  log_info("Window + OpenGL 4.6 ready");
}

Window::~Window() {
  if (window_) {
    glfwDestroyWindow(window_);
    window_ = nullptr;
  }
  glfwTerminate();
}

bool Window::should_close() const { return glfwWindowShouldClose(window_) != 0; }

void Window::poll() {
  glfwPollEvents();
  glfwGetFramebufferSize(window_, &width_, &height_);
}

void Window::swap() { glfwSwapBuffers(window_); }

bool Window::key_down(int key) const { return glfwGetKey(window_, key) == GLFW_PRESS; }

}  // namespace moga
