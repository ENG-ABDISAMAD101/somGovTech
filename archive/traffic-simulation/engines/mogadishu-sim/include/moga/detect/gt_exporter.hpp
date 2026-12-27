#pragma once
#include "moga/detect/plate_tracker.hpp"
#include <string>

namespace moga {

/** Write COCO-ish JSON ground truth for the current frame. */
bool export_frame_gt(const std::string& path, const std::string& camera_id, double time,
                     int frame_w, int frame_h, const std::vector<Detection>& dets);

}  // namespace moga
