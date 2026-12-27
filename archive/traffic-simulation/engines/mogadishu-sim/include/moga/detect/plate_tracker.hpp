#pragma once
#include "moga/camera/cctv_camera.hpp"

#include <glm/mat4x4.hpp>
#include <glm/vec3.hpp>
#include <string>
#include <vector>

namespace moga {
struct DrawVehicle;
}

namespace moga {

struct Detection {
  int track_id = -1;
  float x = 0, y = 0, w = 0, h = 0;  // pixel box (vehicle)
  float plate_x = 0, plate_y = 0, plate_w = 0, plate_h = 0;
  std::string plate_text;
  float confidence = 0.0f;
  float speed_mps = 0.0f;
  bool plate_readable = false;
};

struct PlateLogEntry {
  double time = 0.0;
  std::string camera_id;
  std::string plate;
  int track_id = -1;
  float confidence = 0.0f;
  std::string direction;
};

/**
 * Plate pipeline:
 *  1) Project vehicle AABB from ground-truth pose (sim GT)
 *  2) Estimate rear-plate ROI in image
 *  3) "OCR" from authored plate text when ROI large enough (legibility gate)
 *
 * Honest limitation: full YOLO+TensorRT+RapidOCR is optional (MOGA_WITH_ONNX).
 * This module always exports measurable GT and a working in-engine tracker so
 * accuracy can be scored without faking neural weights.
 */
class PlateTracker {
 public:
  void update(const CctvCamera& cam, const std::vector<DrawVehicle>& vehicles,
              const std::vector<float>& speeds, int frame_w, int frame_h, double sim_time);

  const std::vector<Detection>& detections() const { return dets_; }
  const std::vector<PlateLogEntry>& log() const { return log_; }

 private:
  std::vector<Detection> dets_;
  std::vector<PlateLogEntry> log_;
  std::string last_seen_plate_;
};

}  // namespace moga
