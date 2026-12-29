#pragma once
#include <string>

struct GLFWwindow;

namespace moga {

struct WindowConfig {
  int width = 1920;
  int height = 1080;
  std::string title = "Mogadishu Traffic Sim";
  bool vsync = true;
};

class Window {
 public:
  explicit Window(const WindowConfig& cfg);
  ~Window();

  Window(const Window&) = delete;
  Window& operator=(const Window&) = delete;

  bool should_close() const;
  void poll();
  void swap();
  GLFWwindow* handle() const { return window_; }
  int width() const { return width_; }
  int height() const { return height_; }
  bool key_down(int key) const;

 private:
  GLFWwindow* window_ = nullptr;
  int width_ = 0;
  int height_ = 0;
};

}  // namespace moga
