import re
import unittest

from tests.common import REPO, pilot_cfg
from synth.identity import OCR_EQUIV, IdentityPool, edit_distance, generate_identity, normalize_plate, ocr_key, rng_for
from synth.spec import CATEGORIES, HARD_LETTERS, RESERVED_PLATES, SIMPLE_LETTERS
from synth.splits import plan_dataset

PLATE_TS = re.compile(r"^[A-Z]{2,4}\d{3,6}[A-Z]{0,2}$")  # same pattern as PLATE in packages/shared/src/plate.ts


class Identities(unittest.TestCase):
    def test_simple_alphabet_avoids_every_ocr_confusion_key(self):
        keys = set(OCR_EQUIV) - {"|"}
        self.assertFalse(keys & set(SIMPLE_LETTERS))
        for cat, spec in CATEGORIES.items():
            for i in range(400):
                ident = generate_identity(rng_for(1, cat, i), spec, "simple")
                self.assertFalse(set(ident.normalized) & keys, ident.exact_text)
                self.assertEqual(ident.ocr_key, ident.normalized)

    def test_formats_match_spec_and_repo_pattern(self):
        lengths = {"car": 7, "motorcycle": 7, "bajaj": 6, "commercial": 7, "government": 6, "other": 5}
        for cat, spec in CATEGORIES.items():
            for mode in ("simple", "confusable"):
                for i in range(100):
                    ident = generate_identity(rng_for(3, cat, mode, i), spec, mode)
                    self.assertEqual(len(ident.normalized), lengths[cat])
                    self.assertRegex(ident.normalized, PLATE_TS)
                    self.assertEqual(("\n" in ident.exact_text), spec.two_line)
                    self.assertNotIn("DEMO", ident.exact_text)

    def test_exact_text_is_reported_separately_from_normalized_text(self):
        ident = generate_identity(rng_for(5, "motorcycle", 0), CATEGORIES["motorcycle"])
        self.assertIn("\n", ident.exact_text)
        self.assertNotIn("\n", ident.normalized)
        car = generate_identity(rng_for(5, "car", 0), CATEGORIES["car"])
        self.assertIn(" ", car.exact_text)
        self.assertEqual(car.normalized, car.exact_text.replace(" ", ""))

    def test_confusable_mode_keeps_difficult_characters_unfolded(self):
        seen = set()
        for cat, spec in CATEGORIES.items():
            for i in range(300):
                ident = generate_identity(rng_for(9, cat, i), spec, "confusable")
                letters = {c for c in ident.normalized if c.isalpha()}
                self.assertTrue(letters & set(HARD_LETTERS), ident.exact_text)
                seen |= letters
                self.assertTrue(ident.hard)
                if letters & set(OCR_EQUIV):  # folding changes the key but never the ground truth
                    self.assertNotEqual(ident.ocr_key, ident.normalized)
                    self.assertTrue(set(ident.normalized) & set(OCR_EQUIV))
        for ch in "OIBSY":
            self.assertIn(ch, seen)

    def test_ocr_tables_match_plate_ts(self):
        ts = REPO / "packages" / "shared" / "src" / "plate.ts"
        if not ts.exists():
            self.skipTest("plate.ts not present")
        body = re.search(r"const OCR_EQUIV: Record<string, string> = \{(.*?)\n\}", ts.read_text(encoding="utf-8"), re.S).group(1)
        parsed = {m.group(1).strip("'"): m.group(2) for m in re.finditer(r"(\w+|'\|'):\s*'(.)'", body)}
        self.assertEqual(parsed, OCR_EQUIV)

    def test_helpers(self):
        self.assertEqual(normalize_plate("kma-48 21"), "KMA4821")
        self.assertEqual(ocr_key("BOS1"), "8051")
        self.assertEqual(edit_distance("KMA4821", "KMA4827"), 1)
        self.assertEqual(edit_distance("", "AB"), 2)

    def test_pool_rejects_reserved_duplicate_and_near_identities(self):
        pool = IdentityPool(2)
        spec = CATEGORIES["car"]
        a = generate_identity(rng_for(1, "a"), spec)
        self.assertIsNone(pool.conflict(a))
        pool.add("train", a)
        self.assertEqual(pool.conflict(a), "duplicate_text")
        from synth.identity import build_identity

        near = build_identity(spec, (a.groups[0], a.groups[1][:-1] + str((int(a.groups[1][-1]) + 1) % 10)))
        self.assertEqual(pool.conflict(near), "too_close")
        res = build_identity(CATEGORIES["bajaj"], ("HJ", "4402"))
        self.assertIn(res.normalized, RESERVED_PLATES)
        self.assertEqual(pool.conflict(res), "reserved")

    def test_pilot_identities_unique_and_far_apart(self):
        for mode in ("simple", "confusable"):
            cfg = pilot_cfg()
            cfg["identity_mode"] = mode
            idents = [s.identity for s in plan_dataset(cfg)]
            self.assertEqual(len({i.normalized for i in idents}), 120)
            self.assertEqual(len({i.ocr_key for i in idents}), 120)
            for x in range(len(idents)):
                for y in range(x + 1, len(idents)):
                    self.assertGreaterEqual(edit_distance(idents[x].normalized, idents[y].normalized), 2)
            self.assertFalse({i.normalized for i in idents} & RESERVED_PLATES)


if __name__ == "__main__":
    unittest.main()
