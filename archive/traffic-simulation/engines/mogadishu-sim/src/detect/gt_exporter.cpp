#include "moga/detect/gt_exporter.hpp"
#include "moga/core/log.hpp"

#include <fstream>

namespace moga {

bool export_frame_gt(const std::string& path, const std::string& camera_id, double time,
                     int frame_w, int frame_h, const std::vector<Detection>& dets) {
  std::ofstream out(path);
  if (!out) {
    log_warn("Cannot write GT: " + path);
    return false;
  }
  out << "{\n";
  out << "  \"camera\": \"" << camera_id << "\",\n";
  out << "  \"time\": " << time << ",\n";
  out << "  \"width\": " << frame_w << ",\n";
  out << "  \"height\": " << frame_h << ",\n";
  out << "  \"detections\": [\n";
  for (size_t i = 0; i < dets.size(); ++i) {
    const auto& d = dets[i];
    out << "    {\"track_id\": " << d.track_id << ", \"plate\": \"" << d.plate_text << "\""
        << ", \"confidence\": " << d.confidence << ", \"bbox\": [" << d.x << "," << d.y << ","
        << d.w << "," << d.h << "]"
        << ", \"plate_bbox\": [" << d.plate_x << "," << d.plate_y << "," << d.plate_w << ","
        << d.plate_h << "]"
        << ", \"speed_mps\": " << d.speed_mps << "}";
    if (i + 1 < dets.size()) out << ",";
    out << "\n";
  }
  out << "  ]\n}\n";
  return true;
}

}  // namespace moga
