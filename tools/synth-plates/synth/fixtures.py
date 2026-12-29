"""Fictional registry and tax fixtures plus a deterministic, conservative lookup.

Everything here is isolated test data: ids use the `synfx-` namespace, nothing is importable into operational
collections, and nothing is derived from images. Status names mirror packages/shared/src/status.ts:
tax GREEN|RED|GRAY (GRAY = unknown) and licence valid|expired|unknown. Production registry logic is not touched.
The confidence threshold is TEST-ONLY and configurable; it is not a validated operational value.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from .identity import edit_distance, normalize_plate, ocr_key, rng_for
from .spec import RESERVED_PLATES, SPLITS
from .splits import Slot

NAMESPACE = "synthetic-fixtures"
ID_PREFIX = "synfx-"

OUTCOME_GREEN = "registered_tax_green"
OUTCOME_RED = "registered_tax_red"
OUTCOME_NONE = "no_registry_match"
OUTCOME_REVIEW = "manual_review"
OUTCOMES = (OUTCOME_GREEN, OUTCOME_RED, OUTCOME_NONE, OUTCOME_REVIEW)
REVIEW_KINDS = ("low_confidence", "ambiguous_near", "fuzzy_near", "registry_incomplete")


def derive_tax_status(rows: list[dict[str, float]]) -> str:
    """Mirror of deriveTaxStatus in packages/shared/src/status.ts."""
    if not rows:
        return "GRAY"
    if any(r["amountPaid"] + 0.001 < r["amount"] for r in rows):
        return "RED"
    if all(r["verifiedAmount"] + 0.001 >= r["amount"] for r in rows):
        return "GREEN"
    return "GRAY"


def derive_licence_status(lic: dict[str, Any] | None, now: datetime) -> str:
    """Mirror of deriveLicenseStatus in packages/shared/src/status.ts."""
    if not lic or not lic.get("expiresAt"):
        return "unknown"
    if lic.get("status") == "suspended":
        return "expired"
    try:
        exp = datetime.fromisoformat(lic["expiresAt"].replace("Z", "+00:00"))
    except ValueError:
        return "unknown"
    return "valid" if exp >= now else "expired"


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class Registry:
    """One registry snapshot. `complete`/`available` decide whether an absent plate can mean 'not registered'."""

    def __init__(self, snap: dict[str, Any], tax_by_vehicle: dict[str, list[dict[str, Any]]]) -> None:
        self.id = snap["id"]
        self.complete = bool(snap["complete"])
        self.available = bool(snap["available"])
        self.by_plate = {normalize_plate(v["plate"]): v for v in snap["vehicles"]}
        self.tax = tax_by_vehicle


def lookup(
    observation: dict[str, Any],
    registry: Registry,
    *,
    confidence_threshold: float,
    near_distance: int = 1,
    as_of: datetime | None = None,
) -> dict[str, Any]:
    """Deterministic registry lookup. Only an exact, confident match yields a tax outcome.

    Anything low-confidence, fuzzy, folded, ambiguous, unverifiable or against an incomplete/unavailable registry
    returns manual_review. A missing record never establishes 'unregistered' unless the registry is complete and
    available, the read is confident, and nothing in the registry is within `near_distance` edits.
    """
    as_of = as_of or datetime(2026, 6, 30, tzinfo=timezone.utc)
    norm = normalize_plate(observation.get("text", ""))
    conf = observation.get("confidence")
    res: dict[str, Any] = {
        "plate": norm,
        "matchType": "none",
        "candidates": [],
        "registrationStatus": None,
        "taxStatus": None,
        "licenceStatus": None,
        "outcome": OUTCOME_REVIEW,
        "reason": None,
        "registry": registry.id,
        "confidenceThresholdTestOnly": confidence_threshold,
        "testOnly": True,
        "establishesViolation": False,
    }
    if not registry.available:
        res["reason"] = "registry_unavailable"
        return res
    if conf is None or conf < confidence_threshold:
        res["reason"] = "low_confidence"
        return res
    if len(norm) < 5:
        res["reason"] = "invalid_plate_text"
        return res
    rec = registry.by_plate.get(norm)
    if rec is not None:
        res["matchType"] = "exact"
        res["registrationStatus"] = rec["registrationStatus"]
        rows = registry.tax.get(rec["_id"], [])
        res["taxStatus"] = derive_tax_status(rows)
        res["licenceStatus"] = derive_licence_status(rec.get("licence"), as_of)
        if res["taxStatus"] == "GREEN":
            res["outcome"] = OUTCOME_GREEN
        elif res["taxStatus"] == "RED":
            res["outcome"] = OUTCOME_RED
        else:
            res["reason"] = "tax_unknown"
        return res
    key = ocr_key(norm)
    folded = [p for p in registry.by_plate if ocr_key(p) == key]
    near = sorted({p for p in registry.by_plate if edit_distance(p, norm) <= near_distance or edit_distance(ocr_key(p), key) <= near_distance})
    if folded:
        res["matchType"] = "ocr_key" if len(folded) == 1 else "ambiguous"
        res["candidates"] = folded
        res["reason"] = "ocr_key_match_unconfirmed" if len(folded) == 1 else "ambiguous_match"
    elif near:
        res["matchType"] = "fuzzy" if len(near) == 1 else "ambiguous"
        res["candidates"] = near
        res["reason"] = "fuzzy_match_unconfirmed" if len(near) == 1 else "ambiguous_match"
    elif registry.complete:
        res["outcome"] = OUTCOME_NONE
        res["reason"] = "absent_from_complete_registry"
    else:
        res["reason"] = "registry_incomplete"
    return res


def _largest_remainder(total: int, mix: dict[str, float]) -> dict[str, int]:
    raw = {k: total * v for k, v in mix.items()}
    out = {k: int(v) for k, v in raw.items()}
    for k in sorted(raw, key=lambda k: (raw[k] - out[k], k), reverse=True)[: total - sum(out.values())]:
        out[k] += 1
    return out


def _mutate_digit(plate: str, which: int) -> str:
    """Change one digit (counting back from the last digit); the letters are never touched."""
    chars = list(plate)
    pos = [i for i, c in enumerate(chars) if c.isdigit()]
    idx = pos[-1 - (which % len(pos))]
    chars[idx] = str((int(chars[idx]) + 3 + which) % 10)
    return "".join(chars)


def build_fixtures(cfg: dict[str, Any], slots: list[Slot]) -> dict[str, Any]:
    fx = cfg["fixtures"]
    seed = cfg["master_seed"]
    y, m, d = (int(v) for v in fx["as_of"].split("-"))
    as_of = datetime(y, m, d, tzinfo=timezone.utc)
    mix = {k: fx["scenario_mix"][k] for k in OUTCOMES}

    scenarios: dict[str, tuple[str, str | None]] = {}  # base_id -> (outcome, review_kind)
    for split in SPLITS:
        group = [s for s in slots if s.split == split]
        counts = _largest_remainder(len(group), mix)
        labels = [o for o in OUTCOMES for _ in range(counts[o])]
        order = rng_for(seed, "scenario", split).permutation(len(group))
        review_i = 0
        for pos, slot in zip(order, group):
            outcome = labels[int(pos)]
            kind = None
            if outcome == OUTCOME_REVIEW:
                kind = REVIEW_KINDS[review_i % len(REVIEW_KINDS)]
                review_i += 1
            scenarios[slot.base_id] = (outcome, kind)

    pilot_plates = {s.identity.normalized for s in slots if s.identity}
    none_plates = [s.identity.normalized for s in slots if s.identity and scenarios[s.base_id][0] == OUTCOME_NONE]
    vehicles: list[dict[str, Any]] = []
    tax: list[dict[str, Any]] = []
    used: set[str] = set(pilot_plates)
    counter = 0

    def add_vehicle(plate: str, category: str, subtype: str | None, tax_kind: str, tag: str) -> None:
        nonlocal counter
        counter += 1
        rng = rng_for(seed, "vehicle", plate)
        vid = f"{ID_PREFIX}veh-{counter:04d}"
        lic_valid = bool(rng.random() < 0.7)
        vehicles.append(
            {
                "_id": vid,
                "plate": plate,
                "category": subtype or {"car": "car", "motorcycle": "motorcycle", "bajaj": "bajaj", "commercial": "commercial", "government": "government", "other": "other"}[category],
                "registrationStatus": "active" if rng.random() < 0.92 else "suspended",
                "licence": {"status": "valid", "expiresAt": _iso(as_of + timedelta(days=int(rng.integers(30, 600)) * (1 if lic_valid else -1)))},
                "ownerRef": f"{ID_PREFIX}owner-{counter:04d}",
                "source": "simulated",
                "tag": tag,
            }
        )
        amount = float(int(rng.integers(40, 121)))
        if tax_kind == "green":
            row = {"amount": amount, "amountPaid": amount, "verifiedAmount": amount, "dueAt": _iso(as_of + timedelta(days=int(rng.integers(20, 300)))), "period": "2026"}
        else:
            row = {"amount": amount, "amountPaid": 0.0 if rng.random() < 0.6 else round(amount / 2), "verifiedAmount": 0.0, "dueAt": _iso(as_of - timedelta(days=int(rng.integers(15, 300)))), "period": "2026"}
            row["verifiedAmount"] = row["amountPaid"]
        tax.append({"_id": f"{ID_PREFIX}asm-{counter:04d}", "vehicleId": vid, **row})

    cases: list[dict[str, Any]] = []
    incomplete_omit: set[str] = set()
    for slot in slots:
        ident = slot.identity
        assert ident is not None
        outcome, kind = scenarios[slot.base_id]
        plate = ident.normalized
        obs = {"text": plate, "confidence": 0.93, "source": "simulated"}
        registry_id = f"{ID_PREFIX}registry-main"
        decoys: list[str] = []
        if outcome == OUTCOME_GREEN:
            add_vehicle(plate, slot.category, ident.subtype, "green", "pilot")
        elif outcome == OUTCOME_RED:
            add_vehicle(plate, slot.category, ident.subtype, "red", "pilot")
        elif outcome == OUTCOME_REVIEW:
            if kind == "low_confidence":
                add_vehicle(plate, slot.category, ident.subtype, "green", "pilot")
                obs["confidence"] = 0.41
            elif kind in ("ambiguous_near", "fuzzy_near"):
                n_decoys = 2 if kind == "ambiguous_near" else 1
                for w in range(n_decoys):
                    cand = _mutate_digit(plate, w)
                    for bump in range(10):
                        near_none = any(edit_distance(cand, q) <= fx["near_candidate_distance"] for q in none_plates if q != plate)
                        if cand not in used and not near_none and cand not in RESERVED_PLATES:
                            break
                        cand = _mutate_digit(cand, w + bump + 1)
                    used.add(cand)
                    decoys.append(cand)
                    add_vehicle(cand, slot.category, ident.subtype, "green", "decoy")
            else:  # registry_incomplete: absent, checked against the incomplete snapshot
                incomplete_omit.add(plate)
                registry_id = f"{ID_PREFIX}registry-incomplete"
        cases.append(
            {
                "caseId": f"case-{slot.base_id}",
                "baseId": slot.base_id,
                "split": slot.split,
                "observation": obs,
                "registry": registry_id,
                "scenario": outcome,
                "reviewKind": kind,
                "decoyPlates": decoys,
                "expectedOutcome": outcome,
            }
        )

    main_snap = {"id": f"{ID_PREFIX}registry-main", "complete": True, "available": True, "vehicles": vehicles}
    incomplete_snap = {"id": f"{ID_PREFIX}registry-incomplete", "complete": False, "available": True, "vehicles": [v for v in vehicles if v["plate"] not in incomplete_omit]}
    unavailable_snap = {"id": f"{ID_PREFIX}registry-unavailable", "complete": False, "available": False, "vehicles": []}
    extra_plate = next(s.identity.normalized for s in slots if s.identity)
    cases.append(
        {
            "caseId": "case-extra-unavailable",
            "baseId": None,
            "split": None,
            "observation": {"text": extra_plate, "confidence": 0.93, "source": "simulated"},
            "registry": unavailable_snap["id"],
            "scenario": OUTCOME_REVIEW,
            "reviewKind": "registry_unavailable",
            "decoyPlates": [],
            "expectedOutcome": OUTCOME_REVIEW,
        }
    )
    head = {
        "_notice": "FICTIONAL TEST FIXTURE. Invented plates, owners and tax records. Isolated from operational data; never import into a real registry.",
        "namespace": NAMESPACE,
        "operational_import": False,
        "source": "simulated",
        "asOf": fx["as_of"],
        "confidenceThresholdTestOnly": fx["confidence_threshold_TEST_ONLY"],
        "nearCandidateDistance": fx["near_candidate_distance"],
    }
    return {
        "registry": {**head, "snapshots": [main_snap, incomplete_snap, unavailable_snap]},
        "tax": {**head, "assessments": tax},
        "lookup_cases": {**head, "cases": cases},
    }


def registries(fx: dict[str, Any]) -> dict[str, Registry]:
    tax: dict[str, list[dict[str, Any]]] = {}
    for row in fx["tax"]["assessments"]:
        tax.setdefault(row["vehicleId"], []).append(row)
    return {s["id"]: Registry(s, tax) for s in fx["registry"]["snapshots"]}


def run_cases(fx: dict[str, Any], threshold: float | None = None) -> list[dict[str, Any]]:
    regs = registries(fx)
    thr = fx["registry"]["confidenceThresholdTestOnly"] if threshold is None else threshold
    as_of = datetime.fromisoformat(fx["registry"]["asOf"] + "T00:00:00+00:00")
    out = []
    for c in fx["lookup_cases"]["cases"]:
        res = lookup(c["observation"], regs[c["registry"]], confidence_threshold=thr, near_distance=fx["registry"]["nearCandidateDistance"], as_of=as_of)
        out.append({"case": c, "result": res})
    return out


def verify_fixtures(fx: dict[str, Any], plate_texts: set[str]) -> list[str]:
    errs: list[str] = []
    for part in ("registry", "tax", "lookup_cases"):
        if fx[part].get("namespace") != NAMESPACE or fx[part].get("operational_import") is not False:
            errs.append(f"{part}: namespace/isolation markers missing")
    for row in run_cases(fx):
        c, r = row["case"], row["result"]
        if r["outcome"] != c["expectedOutcome"]:
            errs.append(f"{c['caseId']}: got {r['outcome']} ({r['reason']}), expected {c['expectedOutcome']}")
        if r["establishesViolation"] is not False:
            errs.append(f"{c['caseId']}: establishesViolation must be false")
        if c["scenario"] != OUTCOME_REVIEW and r["matchType"] not in ("exact", "none"):
            errs.append(f"{c['caseId']}: unexpected match type {r['matchType']}")
    for snap in fx["registry"]["snapshots"]:
        for v in snap["vehicles"]:
            if not v["_id"].startswith(ID_PREFIX) or v["plate"] in RESERVED_PLATES:
                errs.append(f"bad fixture vehicle {v['_id']}")
    registered = {v["plate"] for v in fx["registry"]["snapshots"][0]["vehicles"]}
    for p in plate_texts:
        c = [x for x in fx["lookup_cases"]["cases"] if x["observation"]["text"] == p]
        if not c:
            errs.append(f"plate {p} has no lookup case")
        elif c[0]["expectedOutcome"] in (OUTCOME_GREEN, OUTCOME_RED) and p not in registered:
            errs.append(f"plate {p} expected registered but absent")
        elif c[0]["expectedOutcome"] == OUTCOME_NONE and p in registered:
            errs.append(f"plate {p} expected unregistered but present")
    return errs
