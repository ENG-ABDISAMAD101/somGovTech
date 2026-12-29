import contextlib
import io
import json
import re
import unittest
from pathlib import Path

from tests.common import ROOT, pilot_cfg, tempdir
from synth.cli import main


def run(argv):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = main(argv)
    return code, out.getvalue(), err.getvalue()


class Cli(unittest.TestCase):
    def test_validate_config_accepts_pilot(self):
        code, out, _ = run(["validate-config"])
        self.assertEqual(code, 0)
        self.assertIn("base=120", out)
        self.assertIn("images=480", out)

    def test_validate_config_rejects_bad_configs(self):
        with tempdir() as t:
            bad = pilot_cfg()
            bad["counts"]["car"]["train"] = -1
            p = Path(t) / "bad.json"
            p.write_text(json.dumps(bad))
            code, _, err = run(["validate-config", "--config", str(p)])
            self.assertEqual(code, 1)
            self.assertIn("car.train", err)
            p.write_text("{not json")
            self.assertEqual(run(["validate-config", "--config", str(p)])[0], 1)
            self.assertEqual(run(["validate-config", "--config", str(Path(t) / "missing.json")])[0], 1)

    def test_plan_renders_nothing_and_lists_identities(self):
        code, out, _ = run(["plan", "--show", "3", "--confusable", "--seed", "11"])
        self.assertEqual(code, 0)
        self.assertIn("planned 120 base samples (no images rendered)", out)
        self.assertEqual(len(re.findall(r"pilot-\w+-\d{4} S-\d{4}", out)), 3)

    def test_generate_refuses_the_full_pilot_without_explicit_cap_and_writes_nothing(self):
        with tempdir() as t:
            code, _, err = run(["generate", "--out", str(Path(t) / "full")])
            self.assertEqual(code, 2)
            self.assertIn("exceeds --max-images", err)
            self.assertFalse((Path(t) / "full").exists())

    def test_generate_refuses_non_empty_output(self):
        with tempdir() as t:
            (Path(t) / "x").mkdir()
            (Path(t) / "x" / "keep.txt").write_text("existing")
            code, _, err = run(["generate", "--smoke", "--out", str(Path(t) / "x")])
            self.assertEqual(code, 1)
            self.assertIn("not empty", err)
            self.assertEqual((Path(t) / "x" / "keep.txt").read_text(), "existing")


class StaticSafety(unittest.TestCase):
    def test_generator_uses_only_stdlib_pillow_numpy_and_no_network(self):
        banned = re.compile(r"^\s*(?:import|from)\s+(socket|urllib|http|requests|ftplib|smtplib|subprocess|cv2|torch|ultralytics|tensorflow|pymongo|redis)\b", re.M)
        for py in (ROOT / "synth").glob("*.py"):
            self.assertIsNone(banned.search(py.read_text(encoding="utf-8")), py.name)

    def test_generator_defines_no_official_security_features(self):
        """No code that would draw seals, emblems, QR codes, holograms or DigSig marks (mentions in docstrings are fine)."""
        pat = re.compile(r"^\s*(?:def|class)\s+\w*(qr|hologram|seal|emblem|digsig|microprint|barcode)\w*", re.M | re.I)
        imp = re.compile(r"^\s*(?:import|from)\s+(qrcode|segno|barcode|pyzbar)\b", re.M)
        for py in (ROOT / "synth").glob("*.py"):
            text = py.read_text(encoding="utf-8")
            self.assertIsNone(pat.search(text), py.name)
            self.assertIsNone(imp.search(text), py.name)


if __name__ == "__main__":
    unittest.main()
