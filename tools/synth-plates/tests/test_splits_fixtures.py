import copy
import unittest
from datetime import datetime, timezone

from tests.common import pilot_cfg
from synth.fixtures import (
    OUTCOME_GREEN, OUTCOME_NONE, OUTCOME_RED, OUTCOME_REVIEW, Registry, build_fixtures, derive_licence_status,
    derive_tax_status, lookup, run_cases, verify_fixtures,
)
from synth.spec import CATEGORY_ORDER, SPLITS
from synth.splits import assign_slots, plan_dataset
from synth.validate import check_leakage

THR = 0.75


def rec(plate, status="active", licence_days=100):
    return {"_id": "synfx-veh-" + plate, "plate": plate, "category": "car", "registrationStatus": status, "licence": {"status": "valid", "expiresAt": "2026-12-01T00:00:00Z"}}


def reg(plates, tax, complete=True, available=True):
    snap = {"id": "synfx-registry-test", "complete": complete, "available": available, "vehicles": [rec(p, s) for p, s in plates]}
    rows = {f"synfx-veh-{p}": [r] for p, r in tax.items()}
    return Registry(snap, rows)


GREEN = {"amount": 50, "amountPaid": 50, "verifiedAmount": 50}
RED = {"amount": 50, "amountPaid": 0, "verifiedAmount": 0}
UNVERIFIED = {"amount": 50, "amountPaid": 50, "verifiedAmount": 0}


def obs(text, conf=0.93):
    return {"text": text, "confidence": conf}


class Splits(unittest.TestCase):
    def test_splits_are_assigned_before_identities_and_match_the_approved_table(self):
        cfg = pilot_cfg()
        slots = assign_slots(cfg)
        self.assertTrue(all(s.identity is None for s in slots))
        for cat in CATEGORY_ORDER:
            for sp in SPLITS:
                self.assertEqual(sum(1 for s in slots if s.category == cat and s.split == sp), cfg["counts"][cat][sp])
        self.assertEqual([s.split for s in slots], [s.split for s in assign_slots(cfg)])
        self.assertEqual(len({s.scene_id for s in slots}), 120)

    def test_no_identity_leakage_across_splits_and_detector_catches_injected_leaks(self):
        for mode in ("simple", "confusable"):
            cfg = pilot_cfg()
            cfg["identity_mode"] = mode
            recs = []
            for s in plan_dataset(cfg):
                for d in range(4):  # base + 3 derivatives share scene, identity and split
                    recs.append({"scene_id": s.scene_id, "base_id": s.base_id, "split": s.split, "plate": {"normalized": s.identity.normalized, "ocr_key": s.identity.ocr_key}})
            self.assertEqual(check_leakage(recs, 2), [], mode)
        # injected: same identity in two splits, scene in two splits, near duplicate across splits
        a = copy.deepcopy(recs[0]); b = copy.deepcopy(recs[-1])
        b["plate"] = dict(a["plate"]); b["split"] = "val" if a["split"] != "val" else "test"
        self.assertTrue(check_leakage([a, b], 2))
        c = copy.deepcopy(a); c["split"] = "val" if a["split"] != "val" else "test"
        self.assertTrue(check_leakage([a, c], 2))
        d = copy.deepcopy(recs[-1]); d["base_id"] = "x"; d["scene_id"] = "S-x"
        d["plate"] = {"normalized": a["plate"]["normalized"][:-1] + ("1" if a["plate"]["normalized"][-1] != "1" else "2"), "ocr_key": "zz"}
        d["split"] = "val" if a["split"] != "val" else "test"
        self.assertTrue(any("near duplicate" in e for e in check_leakage([a, d], 2)))


class Lookup(unittest.TestCase):
    def setUp(self):
        self.r = reg([("KMA4821", "active"), ("HRR2457", "suspended"), ("JFJ1844", "active"), ("JFJ1845", "active")], {"KMA4821": GREEN, "HRR2457": RED, "JFJ1844": GREEN, "JFJ1845": GREEN})

    def go(self, o, r=None, **kw):
        return lookup(o, r or self.r, confidence_threshold=kw.pop("thr", THR), as_of=datetime(2026, 6, 30, tzinfo=timezone.utc))

    def test_four_outcomes(self):
        g = self.go(obs("KMA4821"))
        self.assertEqual((g["outcome"], g["matchType"], g["taxStatus"]), (OUTCOME_GREEN, "exact", "GREEN"))
        red = self.go(obs("HRR 2457"))
        self.assertEqual((red["outcome"], red["taxStatus"]), (OUTCOME_RED, "RED"))
        none = self.go(obs("PTT9999"))
        self.assertEqual((none["outcome"], none["reason"]), (OUTCOME_NONE, "absent_from_complete_registry"))
        self.assertEqual(self.go(obs("KMA4821", 0.3))["outcome"], OUTCOME_REVIEW)

    def test_registration_tax_and_licence_stay_separate(self):
        red = self.go(obs("HRR2457"))
        self.assertEqual(red["registrationStatus"], "suspended")
        self.assertEqual(red["taxStatus"], "RED")
        self.assertIn(red["licenceStatus"], ("valid", "expired", "unknown"))
        self.assertEqual(self.go(obs("KMA4821"))["registrationStatus"], "active")

    def test_low_confidence_never_concludes_unregistered_or_tax_expired(self):
        for conf in (None, 0.0, 0.2, 0.5, 0.74):
            for plate in ("PTT9999", "HRR2457", "KMA4821", "KMA4822"):
                out = self.go(obs(plate, conf))["outcome"]
                self.assertEqual(out, OUTCOME_REVIEW, (plate, conf))

    def test_ambiguous_fuzzy_and_folded_matches_go_to_manual_review(self):
        amb = self.go(obs("JFJ1843"))  # one edit from both JFJ1844 and JFJ1845
        self.assertEqual((amb["outcome"], amb["matchType"], len(amb["candidates"])), (OUTCOME_REVIEW, "ambiguous", 2))
        fuzzy = self.go(obs("KMA4827"))
        self.assertEqual((fuzzy["outcome"], fuzzy["matchType"], fuzzy["candidates"]), (OUTCOME_REVIEW, "fuzzy", ["KMA4821"]))
        folded = self.go(obs("KMA482I"))  # I folds to 1 -> unconfirmed key match
        self.assertEqual((folded["outcome"], folded["matchType"]), (OUTCOME_REVIEW, "ocr_key"))

    def test_absence_in_incomplete_or_unavailable_registry_is_not_unregistered(self):
        inc = reg([("KMA4821", "active")], {"KMA4821": GREEN}, complete=False)
        r = self.go(obs("PTT9999"), inc)
        self.assertEqual((r["outcome"], r["reason"]), (OUTCOME_REVIEW, "registry_incomplete"))
        down = reg([], {}, complete=False, available=False)
        self.assertEqual(self.go(obs("KMA4821"), down)["reason"], "registry_unavailable")

    def test_unverified_tax_is_unknown_not_a_conclusion(self):
        r = reg([("KMA4821", "active")], {"KMA4821": UNVERIFIED})
        out = self.go(obs("KMA4821"), r)
        self.assertEqual((out["taxStatus"], out["outcome"], out["reason"]), ("GRAY", OUTCOME_REVIEW, "tax_unknown"))

    def test_threshold_is_configurable_and_flagged_test_only(self):
        self.assertEqual(self.go(obs("KMA4821", 0.6), thr=0.5)["outcome"], OUTCOME_GREEN)
        self.assertEqual(self.go(obs("KMA4821", 0.6), thr=0.9)["outcome"], OUTCOME_REVIEW)
        out = self.go(obs("KMA4821"))
        self.assertTrue(out["testOnly"])
        self.assertIs(out["establishesViolation"], False)
        fx = pilot_cfg()["fixtures"]
        self.assertIn("confidence_threshold_TEST_ONLY", fx)
        self.assertIn("TEST-ONLY", fx["_notice"])

    def test_status_derivations_mirror_shared_package(self):
        self.assertEqual(derive_tax_status([]), "GRAY")
        self.assertEqual(derive_tax_status([GREEN]), "GREEN")
        self.assertEqual(derive_tax_status([GREEN, RED]), "RED")
        self.assertEqual(derive_tax_status([UNVERIFIED]), "GRAY")
        now = datetime(2026, 6, 30, tzinfo=timezone.utc)
        self.assertEqual(derive_licence_status(None, now), "unknown")
        self.assertEqual(derive_licence_status({"status": "suspended", "expiresAt": "2027-01-01T00:00:00Z"}, now), "expired")
        self.assertEqual(derive_licence_status({"status": "valid", "expiresAt": "2027-01-01T00:00:00Z"}, now), "valid")


class PilotFixtures(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cfg = pilot_cfg()
        cls.slots = plan_dataset(cls.cfg)
        cls.fx = build_fixtures(cls.cfg, cls.slots)

    def test_fixtures_are_consistent_and_isolated(self):
        self.assertEqual(verify_fixtures(self.fx, {s.identity.normalized for s in self.slots}), [])
        for part in self.fx.values():
            self.assertEqual(part["namespace"], "synthetic-fixtures")
            self.assertIs(part["operational_import"], False)
            self.assertIn("FICTIONAL", part["_notice"])

    def test_all_four_scenarios_present_in_every_split_where_feasible(self):
        by = {}
        for c in self.fx["lookup_cases"]["cases"]:
            if c["split"]:
                by.setdefault(c["split"], set()).add(c["expectedOutcome"])
        for sp in SPLITS:
            self.assertEqual(by[sp], {OUTCOME_GREEN, OUTCOME_RED, OUTCOME_NONE, OUTCOME_REVIEW}, sp)

    def test_every_case_resolves_to_its_expected_outcome_and_never_to_a_violation(self):
        for row in run_cases(self.fx):
            self.assertEqual(row["result"]["outcome"], row["case"]["expectedOutcome"], row["case"]["caseId"])
            self.assertIs(row["result"]["establishesViolation"], False)

    def test_lowering_confidence_turns_every_pilot_case_into_manual_review(self):
        for row in run_cases(self.fx, threshold=1.01):
            self.assertEqual(row["result"]["outcome"], OUTCOME_REVIEW)

    def test_fixture_plates_are_not_real_or_seeded_plates(self):
        from synth.spec import RESERVED_PLATES

        for snap in self.fx["registry"]["snapshots"]:
            for v in snap["vehicles"]:
                self.assertTrue(v["_id"].startswith("synfx-"))
                self.assertNotIn(v["plate"], RESERVED_PLATES)


if __name__ == "__main__":
    unittest.main()
