import math
import unittest

import numpy as np
from PIL import Image

from tests.common import pilot_cfg
from synth.geometry import (
    apply_h, box_iou, clip_box, homography, mask_bbox, plate_quad, points_bbox, rect_corners,
    rotation_about, to_yolo, visible_fraction, warp,
)
from synth.identity import rng_for


def random_transform(rng, cw=800, ch=210, W=960, H=540):
    pw = float(rng.uniform(130, 220))
    k = pw / cw
    quad, shift = plate_quad(float(rng.uniform(300, 660)), float(rng.uniform(200, 340)), pw, ch * k, float(rng.uniform(-35, 35)), float(rng.uniform(-15, 15)), float(rng.uniform(-8, 8)))
    h_plate = homography(rect_corners(cw, ch), quad)
    h_rot = rotation_about(float(rng.uniform(-3, 3)), W / 2, H / 2)
    return h_rot @ h_plate, shift


class Geometry(unittest.TestCase):
    def test_homography_maps_corners_exactly(self):
        rng = rng_for(1, "hom")
        for _ in range(20):
            dst = rect_corners(100, 40) * rng.uniform(0.5, 2) + rng.uniform(-20, 20, (4, 2))
            h = homography(rect_corners(100, 40), dst)
            np.testing.assert_allclose(apply_h(h, rect_corners(100, 40)), dst, atol=1e-6)

    def test_corner_shift_stays_within_approved_limit_for_extreme_angles(self):
        for yaw in (-35, 35):
            for pitch in (-15, 15):
                _, shift = plate_quad(480, 270, 200, 52, yaw, pitch, 8)
                self.assertLessEqual(shift, 0.18, (yaw, pitch))

    def test_bbox_matches_rasterised_mask_with_iou_at_least_098(self):
        rng = rng_for(2, "mask")
        worst = 1.0
        for _ in range(60):
            h, _ = random_transform(rng)
            box = points_bbox(apply_h(h, rect_corners(800, 210)))
            worst = min(worst, box_iou(box, mask_bbox(h, (800, 210))))
        self.assertGreaterEqual(worst, 0.98, worst)

    def test_two_stage_warp_pixels_land_inside_tracked_quad(self):
        """Render a solid plate through the real plate-warp + scene-rotation path and measure the pixels it covers."""
        rng = rng_for(3, "pix")
        for _ in range(8):
            pw = 200.0
            quad, _ = plate_quad(480, 270, pw, 210 * pw / 800, float(rng.uniform(-30, 30)), float(rng.uniform(-12, 12)), float(rng.uniform(-6, 6)))
            h_plate = homography(rect_corners(800, 210), quad)
            h_rot = rotation_about(2.5, 480, 270)
            plate = Image.new("L", (800, 210), 255)
            canvas = warp(plate, h_plate, (960, 540), Image.Resampling.BILINEAR)
            canvas = warp(canvas, h_rot, (960, 540), Image.Resampling.BILINEAR)
            ys, xs = np.where(np.asarray(canvas) > 127)
            measured = (xs.min(), ys.min(), xs.max() + 1, ys.max() + 1)
            expected = points_bbox(apply_h(h_rot @ h_plate, rect_corners(800, 210)))
            for m, e in zip(measured, expected):
                self.assertLess(abs(m - e), 1.6)

    def test_visible_fraction_and_clipping(self):
        q = np.array([[10, 10], [110, 10], [110, 50], [10, 50]], dtype=float)
        self.assertAlmostEqual(visible_fraction(q, 960, 540), 1.0)
        self.assertAlmostEqual(visible_fraction(q + [-60, 0], 960, 540), 50 / 100, places=6)
        self.assertEqual(visible_fraction(q + [2000, 0], 960, 540), 0.0)
        self.assertEqual(clip_box((-5, -5, 20, 2000), 960, 540), (0.0, 0.0, 20, 540.0))

    def test_yolo_conversion_roundtrip(self):
        cx, cy, w, h = to_yolo((100, 50, 300, 150), 960, 540)
        self.assertAlmostEqual((cx - w / 2) * 960, 100)
        self.assertAlmostEqual((cy + h / 2) * 540, 150)

    def test_rotation_is_about_the_requested_centre(self):
        h = rotation_about(90, 100, 100)
        np.testing.assert_allclose(apply_h(h, np.array([[100, 100], [200, 100]])), [[100, 100], [100, 200]], atol=1e-9)


if __name__ == "__main__":
    unittest.main()
