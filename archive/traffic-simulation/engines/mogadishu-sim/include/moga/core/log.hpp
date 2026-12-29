#pragma once
#include <cstdio>
#include <string_view>

namespace moga {

enum class LogLevel { Info, Warn, Error };

inline void log(LogLevel level, std::string_view msg) {
  const char* tag = level == LogLevel::Info ? "I" : level == LogLevel::Warn ? "W" : "E";
  std::fprintf(stderr, "[moga][%s] %.*s\n", tag, static_cast<int>(msg.size()), msg.data());
}

inline void log_info(std::string_view msg) { log(LogLevel::Info, msg); }
inline void log_warn(std::string_view msg) { log(LogLevel::Warn, msg); }
inline void log_error(std::string_view msg) { log(LogLevel::Error, msg); }

}  // namespace moga
