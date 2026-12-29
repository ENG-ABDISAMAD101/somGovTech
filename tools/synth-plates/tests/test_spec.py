import copy
import unittest

from tests.common import pilot_cfg
from synth.spec import CATEGORIES, CATEGORY_ORDER, SPLITS, ConfigError, totals, validate_config


class CategorySpecs(unittest.TestCase):
    def test_six_categories_with_unique_class_ids(self):
        self.assertEqual(list(CATEGORIES), list(CATEGORY_ORDER))
        self.assertEqual(sorted(s.class_id for s in CATEGORIES.values()), [0, 1, 2, 3, 4, 5])

    def test_ocr_region_is_inside_body_and_outside_demo_strip(self):
        for s in CATEGORIES.values():
            x0, y0, x1, y1 = s.ocr_box
            self.assertLessEqual(y1, s.body_h, s.name)
            self.assertGreaterEqual(s.strip_box[1], y1, s.name)
            self.assertEqual(s.strip_box[3], s.canvas[1])
            self.assertEqual(s.canvas[1], s.body_h + s.strip_h)

    def test_approved_layouts(self):
        # body sizes keep the approved aspect ratios; the DEMO strip (R1: taller, for >= 10 px glyphs) is added below the body
        self.assertEqual(CATEGORIES["car"].body_size, (800, 160))
        self.assertEqual(CATEGORIES["car"].canvas, (800, 260))
        self.assertEqual(CATEGORIES["motorcycle"].body_size, (440, 270))
        self.assertEqual(CATEGORIES["motorcycle"].canvas, (440, 460))
        self.assertAlmostEqual(CATEGORIES["bajaj"].body_ratio, 3.75)
        self.assertTrue(CATEGORIES["motorcycle"].two_line)
        self.assertEqual(sum(not s.two_line for s in CATEGORIES.values()), 5)
        self.assertEqual(CATEGORIES["bajaj"].groups, ("LL", "NNNN"))


class ApprovedAcceptanceThresholds(unittest.TestCase):
    def test_demo_thresholds_are_the_original_p24b_values(self):
        th = pilot_cfg()["thresholds"]
        self.assertEqual(th["min_demo_text_height_px"], 10)
        self.assertEqual(th["min_demo_text_contrast"], 40)
        self.assertEqual(th["min_strip_visible"], 0.90)
        self.assertEqual(th["min_bbox_iou"], 0.98)
        self.assertNotIn("min_strip_height_px", th)  # the band-height stand-in is gone

    def test_every_category_strip_names_demo_and_synthetic(self):
        for s in CATEGORIES.values():
            text = " ".join(s.strip_lines)
            self.assertIn("DEMO", text)
            self.assertIn("SYNTHETIC", text)


class PilotConfig(unittest.TestCase):
    def test_pilot_numbers(self):
        cfg = pilot_cfg()
        validate_config(cfg)
        t = totals(cfg)
        self.assertEqual((t["base"], t["derivatives"], t["images"]), (120, 360, 480))
        self.assertEqual(t["per_split"], {"train": 84, "val": 18, "test": 18})
        want = {"car": 40, "motorcycle": 25, "bajaj": 25, "commercial": 15, "government": 10, "other": 5}
        for cat, n in want.items():
            self.assertEqual(sum(cfg["counts"][cat][s] for s in SPLITS), n, cat)
        self.assertEqual(cfg["derivatives_per_base"], 3)

    def test_invalid_configs_are_rejected(self):
        base = pilot_cfg()
        cases = []
        c = copy.deepcopy(base); c["counts"]["spaceship"] = {"train": 1, "val": 1, "test": 1}; cases.append(c)
        c = copy.deepcopy(base); del c["counts"]["bajaj"]; cases.append(c)
        c = copy.deepcopy(base); c["counts"]["car"]["val"] = 0; cases.append(c)  # require_all_splits
        c = copy.deepcopy(base); c["derivatives_per_base"] = 2; cases.append(c)
        c = copy.deepcopy(base); c["derivative_profiles"].append("ghost"); c["derivatives_per_base"] = 4; cases.append(c)
        c = copy.deepcopy(base); c["profiles"]["day"]["yaw_deg"] = [10, -10]; cases.append(c)
        c = copy.deepcopy(base); c["master_seed"] = "x"; cases.append(c)
        c = copy.deepcopy(base); c["identity_mode"] = "wild"; cases.append(c)
        for i, c in enumerate(cases):
            with self.assertRaises(ConfigError, msg=f"case {i}"):
                validate_config(c)


if __name__ == "__main__":
    unittest.main()
