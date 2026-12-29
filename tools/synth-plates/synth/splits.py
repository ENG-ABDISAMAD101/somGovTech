"""Split assignment (before any rendering) and leakage-free identity planning."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from .identity import Identity, IdentityPool, generate_identity, rng_for
from .spec import CATEGORIES, CATEGORY_ORDER, SPLITS


@dataclass
class Slot:
    base_id: str
    scene_id: str
    category: str
    split: str
    index: int
    identity: Identity | None = None


def id_prefix(cfg: dict[str, Any]) -> str:
    return cfg.get("id_prefix") or cfg["dataset_id"].split("-")[0]


def assign_slots(cfg: dict[str, Any]) -> list[Slot]:
    """Decide every base sample's split up front. Derivatives later inherit their parent's split."""
    slots: list[Slot] = []
    scene = 0
    for cat in CATEGORY_ORDER:
        row = cfg["counts"][cat]
        labels = [s for s in SPLITS for _ in range(row[s])]
        order = rng_for(cfg["master_seed"], "split", cat).permutation(len(labels))
        for i, pos in enumerate(order):
            scene += 1
            slots.append(Slot(f"{id_prefix(cfg)}-{cat}-{i + 1:04d}", f"S-{scene:04d}", cat, labels[int(pos)], i + 1))
    return slots


def plan_dataset(cfg: dict[str, Any]) -> list[Slot]:
    slots = assign_slots(cfg)
    pool = IdentityPool(cfg["thresholds"]["min_edit_distance"])
    mode = cfg.get("identity_mode", "simple")
    for slot in slots:
        spec = CATEGORIES[slot.category]
        for attempt in range(1000):
            ident = generate_identity(rng_for(cfg["master_seed"], "identity", slot.base_id, attempt), spec, mode)
            if pool.conflict(ident) is None:
                pool.add(slot.split, ident)
                slot.identity = ident
                break
        else:
            raise RuntimeError(f"no conflict-free identity for {slot.base_id}")
    return slots
