#include "moga/app.hpp"
#include "moga/core/log.hpp"

#include <exception>
#include <iostream>

int main() {
  try {
    moga::App app;
    if (!app.init()) {
      moga::log_error("Init failed");
      return 1;
    }
    return app.run();
  } catch (const std::exception& ex) {
    std::cerr << "Fatal: " << ex.what() << "\n";
    return 2;
  }
}
