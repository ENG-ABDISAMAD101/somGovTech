import json
import os
import shutil
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

from tests.common import pilot_cfg, tempdir, tiny_cfg
from synth.pipeline import GenerationError, generate
from synth.spec import CATEGORIES, CATEGORY_ORDER, SPLITS, shrink_config, totals
from synth.validate import measure_demo, validate_dataset
from synth.plate_render import FontProvider
from synth.writers import sha256_file

FONTS = FontProvider()


def smoke_cfg():
    return shrink_config(pilot_cfg(), 1, ["night"])


class Generated(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempdir()
        cls.root = Path(cls.tmp.name) / "ds"
        cls.cfg = smoke_cfg()
        cls.manifest = generate(cls.cfg, cls.root, FONTS)
        cls.metas = [json.loads(p.read_text(encoding="utf-8")) for p in sorted((cls.root / "meta").glob("*/*.json"))]

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_counts_and_distribution(self):
        t = totals(self.cfg)
        self.assertEqual((t["base"], t["images"]), (18, 36))
        self.assertEqual(len(self.metas), 36)
        for cat in CATEGORY_ORDER:
            for sp in SPLITS:
                got = {m["base_id"] for m in self.metas if m["category"] == cat and m["split"] == sp}
                self.assertEqual(len(got), 1, (cat, sp))
        self.assertEqual(sum(1 for m in self.metas if m["is_augmented_derivative"]), 18)
        self.assertEqual(sum(1 for m in self.metas if not m["is_augmented_derivative"]), 18)

    def test_full_dataset_audit_passes(self):
        self.assertEqual(validate_dataset(self.root, FONTS), [])

    def test_derivatives_stay_in_their_parents_split_and_share_identity(self):
        by_base = {}
        for m in self.metas:
            by_base.setdefault(m["base_id"], []).append(m)
        for base, ms in by_base.items():
            self.assertEqual(len({m["split"] for m in ms}), 1, base)
            self.assertEqual(len({m["plate"]["normalized"] for m in ms}), 1, base)
            self.assertEqual(len({m["scene_id"] for m in ms}), 1, base)
            for m in ms:
                self.assertTrue(m["sample_id"].startswith(base + "-a"))

    def test_annotations_are_correct(self):
        W, H = self.cfg["image_size"]
        for m in self.metas:
            sid, sp = m["sample_id"], m["split"]
            vl = (self.root / "vehicle_det/labels" / sp / f"{sid}.txt").read_text().split()
            pl = (self.root / "plate_det/labels" / sp / f"{sid}.txt").read_text().split()
            self.assertEqual(int(vl[0]), CATEGORIES[m["category"]].class_id)
            self.assertEqual(int(pl[0]), 0)
            cx, cy, w, h = (float(v) for v in pl[1:])
            box = [(cx - w / 2) * W, (cy - h / 2) * H, (cx + w / 2) * W, (cy + h / 2) * H]
            for a, b in zip(box, m["plate_bbox_px"]):
                self.assertAlmostEqual(a, b, delta=0.01)
            vx, vy, vw, vh = (float(v) for v in vl[1:])
            vbox = [(vx - vw / 2) * W, (vy - vh / 2) * H, (vx + vw / 2) * W, (vy + vh / 2) * H]
            for a, b in zip(vbox, m["vehicle_bbox_px"]):
                self.assertAlmostEqual(a, b, delta=0.01)
            self.assertGreaterEqual(m["validation"]["bbox_iou"], 0.98)
            self.assertGreaterEqual(m["validation"]["plate_visible"], 0.85)
            pb, vb = m["plate_bbox_px"], m["vehicle_bbox_px"]
            self.assertTrue(pb[0] >= vb[0] - 2 and pb[1] >= vb[1] - 2 and pb[2] <= vb[2] + 2 and pb[3] <= vb[3] + 2, sid)

    def test_ocr_ground_truth_is_consistent_and_excludes_demo_text(self):
        rows = {}
        for sp in SPLITS:
            lines = (self.root / "ocr" / f"labels.{sp}.tsv").read_text(encoding="utf-8").splitlines()
            self.assertEqual(lines[0], "path\texact_text\tnormalized_text")
            for line in lines[1:]:
                path, exact, norm = line.split("\t")
                rows[path] = (exact.replace("\\n", "\n"), norm)
        self.assertEqual(len(rows), 36)
        for m in self.metas:
            exact, norm = rows[f"ocr/images/{m['split']}/{m['sample_id']}.png"]
            self.assertEqual(exact, m["plate"]["exact_text"])
            self.assertEqual(norm, m["plate"]["normalized"])
            self.assertNotIn("DEMO", exact + norm)
            self.assertNotIn("SYNTHETIC", exact + norm)
            self.assertEqual(norm, "".join(c for c in exact if c.isalnum()))

    def test_demo_marking_meets_the_approved_thresholds_in_every_stored_file(self):
        th = self.cfg["thresholds"]
        for m in self.metas:
            spec = CATEGORIES[m["category"]]
            path = self.root / m["image"]["file"]
            occ = (m["augmentation"]["applied"].get("occlusion") or {}).get("rect_px")
            with Image.open(path) as im:
                self.assertIn(b"SYNTHETIC-DEMO", im.info["comment"])
                mm = measure_demo(im.convert("RGB"), np.array(m["strip_quad"]), spec, FONTS, occ, th["min_demo_text_contrast"])
            sid = m["sample_id"]
            self.assertGreaterEqual(mm["text_height_px"], 10, sid)
            self.assertGreaterEqual(mm["text_contrast"], 40, sid)
            self.assertGreaterEqual(mm["strip_visible"], 0.90, sid)
            self.assertGreaterEqual(mm["strip_ncc"], th["min_strip_ncc"], sid)  # supplementary
            self.assertGreaterEqual(m["demo"]["text_height_px"], 10)
            with Image.open(self.root / "ocr" / "images" / m["split"] / f"{m['sample_id']}.png") as crop:
                self.assertIn("SYNTHETIC-DEMO", crop.text["synthetic"])
        self.assertIn("SYNTHETIC DEMO", (self.root / "DATASET_NOTICE.md").read_text())

    def test_manifest_records_reproducibility_data(self):
        m = self.manifest
        self.assertEqual(m["master_seed"], self.cfg["master_seed"])
        for key in ("python", "pillow", "numpy", "jpeg_library", "zlib", "freetype", "generator_version"):
            self.assertTrue(m["environment"][key], key)
        self.assertRegex(m["font"]["sha256"], r"^[0-9a-f]{64}$")
        self.assertFalse(m["font"]["redistributed"])
        self.assertTrue(m["not_for_production_training"])
        for rel, digest in m["files"].items():
            self.assertEqual(sha256_file(self.root / rel), digest, rel)
        self.assertFalse([p for p in self.root.rglob("*") if p.suffix.lower() in (".ttf", ".otf", ".ttc")])

    def test_resource_use_is_bounded(self):
        rep = json.loads((self.root / "run_report.json").read_text())
        if rep["peak_rss_mb"] is not None:
            self.assertLess(rep["peak_rss_mb"], 300)
        self.assertLess(rep["bytes_written"], 30 * 1024 * 1024)
        print(f"\n[resources] smoke run: {rep['files']} files, {rep['bytes_written'] / 1e6:.1f} MB, peak RSS {rep['peak_rss_mb']} MB")

    def test_audit_detects_tampering(self):
        sid = self.metas[0]["sample_id"]
        sp = self.metas[0]["split"]
        label = self.root / "plate_det/labels" / sp / f"{sid}.txt"
        original = label.read_bytes()
        try:
            label.write_text("3 0.5 0.5 0.1 0.1\n")
            errs = validate_dataset(self.root, FONTS)
            self.assertTrue(any("class" in e for e in errs) and any("hash mismatch" in e for e in errs), errs)
            label.write_text("0 1.5 0.5 0.1 0.1\n")
            self.assertTrue(any("label invalid" in e for e in validate_dataset(self.root, FONTS)))
        finally:
            label.write_bytes(original)
        self.assertEqual(validate_dataset(self.root, FONTS), [])

    def test_refuses_to_write_into_a_non_empty_directory(self):
        with self.assertRaises(GenerationError):
            generate(self.cfg, self.root, FONTS)
        self.assertEqual(validate_dataset(self.root, FONTS), [])


class Determinism(unittest.TestCase):
    def test_same_seed_reproduces_every_file_and_other_seed_differs(self):
        with tempdir() as t:
            cfg = tiny_cfg()
            a = generate(cfg, Path(t) / "a", FONTS)
            b = generate(cfg, Path(t) / "b", FONTS)
            self.assertEqual(a["files"], b["files"])
            self.assertEqual((Path(t) / "a" / "manifest.json").read_bytes(), (Path(t) / "b" / "manifest.json").read_bytes())
            other = dict(cfg, master_seed=cfg["master_seed"] + 1)
            c = generate(other, Path(t) / "c", FONTS)
            changed = [k for k in a["files"] if k.endswith(".jpg") and a["files"][k] != c["files"].get(k)]
            self.assertTrue(changed)
            self.assertEqual(sum(k.endswith('.jpg') for k in a['files']), 6 * 2 * 2)  # 6 bases x (base + 1 derivative) x 2 task copies


if __name__ == "__main__":
    unittest.main()
