import unittest

import numpy as np
from PIL import Image, ImageFilter

from tests.common import pilot_cfg
from synth.augment import _motion_blur, encode_jpeg
from synth.geometry import apply_h, homography, plate_quad, rect_corners, warp
from synth.identity import generate_identity, rng_for
from synth.plate_render import MAGENTA, FontProvider, render_plate, strip_layout
from synth.spec import CATEGORIES, STRIP_CAP_PX
from synth.validate import check_sample, measure_demo

FONTS = FontProvider()
TH = pilot_cfg()["thresholds"]
W, H = 960, 540


def place(spec, plate_w, yaw=0.0, pitch=0.0, roll=0.0, bg=120):
    """A plate of `plate_w` px (width of its canvas) on a flat grey frame, like the generator does. Returns image + quads."""
    r = render_plate(spec, generate_identity(rng_for(4, spec.name), spec), FONTS)
    cw, ch = spec.canvas
    k = plate_w / cw
    quad, shift = plate_quad(W / 2, H / 2, plate_w, ch * k, yaw, pitch, roll)
    h = homography(rect_corners(cw, ch), quad)
    small = r.image.resize((max(2, round(cw * min(1, 2 * k))), max(2, round(ch * min(1, 2 * k)))), Image.Resampling.LANCZOS)
    s = small.size[0] / cw
    from synth.geometry import scaling

    canvas = Image.new("RGBA", (W, H), (bg, bg, bg, 255))
    canvas.alpha_composite(warp(small, h @ scaling(1 / s), (W, H), Image.Resampling.BICUBIC))
    x0, y0, x1, y1 = spec.strip_box
    strip_q = apply_h(h, np.array([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], dtype=float))
    return canvas.convert("RGB"), quad, strip_q, h, shift


def reread(img, quality=90):
    import io

    return Image.open(io.BytesIO(encode_jpeg(img, quality))).convert("RGB")


class PlateRendering(unittest.TestCase):
    def test_every_category_renders_with_demo_strip_outside_ocr_region(self):
        for name, spec in CATEGORIES.items():
            r = render_plate(spec, generate_identity(rng_for(4, name), spec), FONTS)
            self.assertEqual(r.image.size, spec.canvas)
            arr = np.asarray(r.image.convert("RGB"))
            strip = arr[spec.strip_box[1] : spec.strip_box[3]]
            self.assertGreater((np.abs(strip.astype(int) - np.array(MAGENTA)).sum(axis=2) < 30).mean(), 0.02, name)
            self.assertGreater((strip.min(axis=2) > 240).mean(), 0.05, name)
            self.assertEqual(len(r.ink_boxes), 2 if spec.two_line else 1)
            x0, y0, x1, y1 = spec.ocr_box
            for b in r.ink_boxes:
                self.assertTrue(b[0] >= x0 and b[1] >= y0 and b[2] <= x1 and b[3] <= y1, (name, b))
            ocr = arr[y0:y1, x0:x1]
            self.assertEqual(int((np.abs(ocr.astype(int) - np.array(MAGENTA)).sum(axis=2) < 30).sum()), 0, name)

    def test_demo_glyphs_are_tall_enough_in_every_category_and_separate_from_ocr_region(self):
        for name, spec in CATEGORIES.items():
            lay = strip_layout(spec, FONTS)
            self.assertEqual({l.text for l in lay.lines}, set(spec.strip_lines))
            for line in lay.lines:
                self.assertGreaterEqual(line.rows[1] - line.rows[0], STRIP_CAP_PX, name)  # glyph height, not band height
                self.assertGreaterEqual(spec.body_h + line.rows[0], spec.ocr_box[3], name)  # strictly below the OCR region
            ink = np.asarray(lay.mask) > 127
            self.assertGreater(ink.sum(), 1000)
            self.assertGreaterEqual(lay.squash, 0.5, name)

    def test_two_line_plate_reads_top_then_bottom(self):
        spec = CATEGORIES["motorcycle"]
        r = render_plate(spec, generate_identity(rng_for(6, "m"), spec), FONTS)
        self.assertLess(r.ink_boxes[0][3], r.ink_boxes[1][1] + 1)


class DemoMarkingMeasurement(unittest.TestCase):
    """Regression tests for the P2.4B acceptance criteria: glyph height >= 10 px, contrast >= 40/255, strip visibility >= 90%."""

    def measure(self, img, strip_q, spec, occ=None):
        return measure_demo(img, strip_q, spec, FONTS, occ, TH["min_demo_text_contrast"])

    def test_all_six_categories_pass_when_clean(self):
        for name, spec in CATEGORIES.items():
            img, _, sq, _, _ = place(spec, 0.2 * spec.canvas[0])
            m = self.measure(reread(img), sq, spec)
            self.assertGreaterEqual(m["text_height_px"], 10, name)
            self.assertGreaterEqual(m["text_contrast"], 40, name)
            self.assertGreaterEqual(m["strip_visible"], 0.90, name)
            self.assertAlmostEqual(m["text_height_geometric_px"], (STRIP_CAP_PX + 3) * 0.2, delta=1.5, msg=name)

    def test_measured_height_tracks_actual_glyph_height_not_band_height(self):
        spec = CATEGORIES["car"]
        img, _, sq, _, _ = place(spec, 800 * 0.15)
        m = self.measure(reread(img), sq, spec)
        band = float(np.linalg.norm(sq[3] - sq[0]))
        self.assertLess(m["text_height_px"], band * 0.9)  # glyphs are shorter than the band that holds them
        self.assertAlmostEqual(m["text_height_measured_px"], 79 * 0.15, delta=1.5)

    def test_glyphs_below_ten_pixels_are_rejected(self):
        spec = CATEGORIES["car"]
        img, quad, sq, h, shift = place(spec, 800 * 0.10)  # 76 * 0.10 = 7.6 px glyphs
        fails, m = check_sample(spec, reread(img), quad, sq, (0, 0, W, H), h, shift, None, FONTS, TH)
        self.assertLess(m["text_height_px"], 10)
        self.assertTrue(any("DEMO text only" in f for f in fails), fails)

    def test_low_contrast_is_rejected(self):
        spec = CATEGORIES["bajaj"]
        img, quad, sq, h, shift = place(spec, 600 * 0.2)
        flat = Image.fromarray(np.clip((np.asarray(img, dtype=float) - 128) * 0.14 + 128, 0, 255).astype(np.uint8))  # 255 * 0.14 ~ 35 levels
        fails, m = check_sample(spec, reread(flat, 95), quad, sq, (0, 0, W, H), h, shift, None, FONTS, TH)
        self.assertLess(m["text_contrast"], 40)
        self.assertTrue(any("contrast" in f for f in fails), fails)

    def test_covered_or_unreadable_marking_is_rejected(self):
        spec = CATEGORIES["government"]
        img, quad, sq, h, shift = place(spec, 720 * 0.2)
        x0, y0, x1, y1 = sq[:, 0].min(), sq[:, 1].min(), sq[:, 0].max(), sq[:, 1].max()
        covered = img.copy()
        covered.paste((120, 120, 120), (int(x0) - 2, int(y0) - 2, int(x1) + 2, int(y1) + 2))
        fails, m = check_sample(spec, reread(covered), quad, sq, (0, 0, W, H), h, shift, None, FONTS, TH)
        self.assertLess(m["strip_visible"], 0.9)
        self.assertTrue(any("visible" in f or "contrast" in f for f in fails), fails)
        blurred = img.filter(ImageFilter.GaussianBlur(9))
        fails, m = check_sample(spec, reread(blurred), quad, sq, (0, 0, W, H), h, shift, None, FONTS, TH)
        self.assertTrue(fails, "a heavily blurred marking must be rejected")

    def test_insufficient_visibility_is_rejected(self):
        spec = CATEGORIES["car"]
        img, quad, sq, h, shift = place(spec, 800 * 0.2)
        x0, y0, x1, y1 = sq[:, 0].min(), sq[:, 1].min(), sq[:, 0].max(), sq[:, 1].max()
        part = img.copy()  # hide the right third of the strip: ~2/3 of the glyph segments remain
        part.paste((120, 120, 120), (int(x0 + (x1 - x0) * 0.66), int(y0) - 2, int(x1) + 2, int(y1) + 2))
        m = self.measure(reread(part), sq, spec)
        self.assertLess(m["strip_visible"], 0.9)
        # an occlusion rectangle over the strip is counted too, even if the pixels were not repainted
        m2 = self.measure(reread(img), sq, spec, occ=[int(x0), int(y0), int(x0 + (x1 - x0) * 0.3), int(y1)])
        self.assertLess(m2["strip_unoccluded"], 0.8)
        self.assertLess(m2["strip_visible"], 0.9)
        # off-frame strip
        off, quad2, sq2, h2, s2 = place(spec, 800 * 0.2)
        fails, m3 = check_sample(spec, reread(off), quad2 + [700, 0], sq2 + [700, 0], (0, 0, W, H), h2, s2, None, FONTS, TH)
        self.assertTrue(any("visible" in f for f in fails), fails)

    def test_marking_survives_blur_perspective_downscale_and_jpeg_when_moderate(self):
        spec = CATEGORIES["car"]
        img, quad, sq, h, shift = place(spec, 800 * 0.19, yaw=28, pitch=10, roll=4)
        arr = _motion_blur(np.asarray(img, dtype=np.float32), 3, 5.0)
        small = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8)).resize((W * 3 // 4, H * 3 // 4), Image.Resampling.BOX).resize((W, H), Image.Resampling.BILINEAR)
        final = reread(small, 60)
        fails, m = check_sample(spec, final, quad, sq, (0, 0, W, H), h, shift, None, FONTS, TH)
        self.assertEqual(fails, [], m)
        self.assertGreaterEqual(m["text_height_px"], 10)
        self.assertGreaterEqual(m["text_contrast"], 40)

    def test_marking_is_measured_on_the_final_image_not_the_clean_plate(self):
        spec = CATEGORIES["car"]
        img, quad, sq, h, shift = place(spec, 800 * 0.19)
        clean = self.measure(reread(img, 95), sq, spec)
        wrecked = self.measure(reread(img.filter(ImageFilter.GaussianBlur(6)), 20), sq, spec)
        self.assertGreater(clean["text_contrast"], wrecked["text_contrast"] + 20)
        self.assertGreater(clean["strip_ncc"], wrecked["strip_ncc"])


if __name__ == "__main__":
    unittest.main()
