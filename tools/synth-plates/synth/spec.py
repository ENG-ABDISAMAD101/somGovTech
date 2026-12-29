"""Plate category specifications and pilot configuration (proposed synthetic design, not an official standard)."""

from __future__ import annotations

import copy
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

# Letters that never appear as keys of the OCR confusion table (O Q D I L Z S B G Y).
SIMPLE_LETTERS = "ACEFHJKMNPRTUVWX"
CONFUSABLE_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
# Letters that OCR engines commonly confuse; confusable mode guarantees at least one per plate.
HARD_LETTERS = "OIBSYDQLZG"
HARD_DIGITS = "012568"
DIGITS = "0123456789"

INVALID_REAL_USE = "Never use these plates as real registration marks."

CATEGORY_ORDER = ("car", "motorcycle", "bajaj", "commercial", "government", "other")
SPLITS = ("train", "val", "test")


# DEMO strip typography (P2.4C-R1): glyph (capital letter) height in plate-canvas pixels. Chosen so that the plate widths in the
# pilot profiles (>= 130 px for an 800 px reference plate) keep every DEMO glyph >= 10 px tall in the final image.
STRIP_CAP_PX = 76
STRIP_MARGIN_PX = 12
STRIP_LINE_GAP_PX = 14


@dataclass(frozen=True)
class CategorySpec:
    name: str
    class_id: int
    body_size: tuple[int, int]  # plate body (w, h) in canvas px; the DEMO strip is added below it
    strip_lines: tuple[str, ...]  # DEMO strip text, one entry per line
    groups: tuple[str, ...]  # 'L' = letter slot, 'N' = digit slot
    two_line: bool
    body_rgb: tuple[int, int, int]
    ink_rgb: tuple[int, int, int]
    ocr_box: tuple[int, int, int, int]  # x0, y0, x1, y1 in canvas px (inside the body, excludes the strip)

    @property
    def body_h(self) -> int:
        return self.body_size[1]

    @property
    def strip_h(self) -> int:
        n = len(self.strip_lines)
        return 2 * STRIP_MARGIN_PX + n * STRIP_CAP_PX + (n - 1) * STRIP_LINE_GAP_PX

    @property
    def canvas(self) -> tuple[int, int]:
        return (self.body_size[0], self.body_h + self.strip_h)

    @property
    def strip_box(self) -> tuple[int, int, int, int]:
        return (0, self.body_h, self.canvas[0], self.canvas[1])

    @property
    def body_ratio(self) -> float:
        return self.body_size[0] / self.body_h

    def __post_init__(self) -> None:
        x0, y0, x1, y1 = self.ocr_box
        w, h = self.body_size
        if not (0 <= x0 < x1 <= w and 0 <= y0 < y1 <= h):
            raise ValueError(f"{self.name}: OCR box must lie inside the plate body, outside the DEMO strip")
        if self.two_line and len(self.groups) != 2:
            raise ValueError(f"{self.name}: two-line plates need exactly two groups")
        text = " ".join(self.strip_lines)
        if "DEMO" not in text or "SYNTHETIC" not in text:
            raise ValueError(f"{self.name}: DEMO strip must say DEMO and SYNTHETIC")


_WIDE = ("DEMO - SYNTHETIC",)
_NARROW = ("DEMO", "SYNTHETIC")

CATEGORIES: dict[str, CategorySpec] = {
    s.name: s
    for s in (
        CategorySpec("car", 0, (800, 160), _WIDE, ("LLL", "NNNN"), False, (246, 246, 240), (20, 20, 20), (40, 16, 760, 144)),
        CategorySpec("motorcycle", 1, (440, 270), _NARROW, ("LL", "NNNNN"), True, (246, 246, 240), (20, 20, 20), (30, 20, 410, 250)),
        CategorySpec("bajaj", 2, (600, 160), _NARROW, ("LL", "NNNN"), False, (250, 228, 120), (25, 25, 20), (30, 16, 570, 144)),
        CategorySpec("commercial", 3, (800, 160), _WIDE, ("LL", "NNNNN"), False, (244, 190, 120), (25, 20, 15), (40, 16, 760, 144)),
        CategorySpec("government", 4, (720, 160), _WIDE, ("LLL", "NNN"), False, (186, 214, 240), (14, 28, 80), (36, 16, 684, 144)),
        CategorySpec("other", 5, (640, 160), _NARROW, ("LL", "NNN"), False, (190, 232, 190), (14, 70, 30), (32, 16, 608, 144)),
    )
}

# Plates of these (normalised) values exist in the repo seed. Generated plates must never equal them.
RESERVED_PLATES = frozenset(
    {"MGD4821", "BN2290", "SO10021", "HJ4402", "DG7781", "WZ1503", "M3L91", "M7A837", "M7A937"}
)

OTHER_SUBTYPES = ("taxi", "ambulance")  # both are values of the shared VehicleCategory type


class ConfigError(ValueError):
    pass


def load_config(path: str | Path) -> dict[str, Any]:
    with open(path, "r", encoding="utf-8") as fh:
        cfg = json.load(fh)
    validate_config(cfg)
    return cfg


def validate_config(cfg: dict[str, Any]) -> None:
    """Raise ConfigError with every problem found (no silent acceptance)."""
    errs: list[str] = []
    for key in ("dataset_id", "version", "master_seed", "image_size", "counts", "derivative_profiles", "profiles", "thresholds"):
        if key not in cfg:
            errs.append(f"missing key: {key}")
    if errs:
        raise ConfigError("; ".join(errs))
    if not isinstance(cfg["master_seed"], int):
        errs.append("master_seed must be an integer")
    w, h = cfg["image_size"]
    if w < 320 or h < 240:
        errs.append("image_size too small")
    counts = cfg["counts"]
    for cat in counts:
        if cat not in CATEGORIES:
            errs.append(f"unknown category: {cat}")
    for cat in CATEGORIES:
        if cat not in counts:
            errs.append(f"missing category counts: {cat}")
            continue
        row = counts[cat]
        for split in SPLITS:
            if split not in row or not isinstance(row[split], int) or row[split] < 0:
                errs.append(f"{cat}.{split} must be a non-negative integer")
        if cfg.get("require_all_splits", True) and all(isinstance(row.get(s), int) for s in SPLITS):
            for split in SPLITS:
                if row[split] < 1:
                    errs.append(f"{cat}.{split} must be >= 1 (require_all_splits)")
    profiles = cfg["profiles"]
    derivs = cfg["derivative_profiles"]
    if cfg.get("derivatives_per_base", len(derivs)) != len(derivs):
        errs.append("derivatives_per_base must equal len(derivative_profiles)")
    for name in list(derivs) + ["clean"]:
        if name not in profiles:
            errs.append(f"derivative profile not defined: {name}")
    for name, prof in profiles.items():
        for key, val in prof.items():
            if isinstance(val, list) and len(val) == 2 and val[0] > val[1]:
                errs.append(f"profile {name}.{key}: range lo > hi")
    th = cfg["thresholds"]
    for key in ("min_bbox_iou", "min_quad_visible", "min_strip_visible", "min_demo_text_height_px", "min_demo_text_contrast", "min_strip_ncc", "max_retries", "min_edit_distance"):
        if key not in th:
            errs.append(f"thresholds.{key} missing")
    if th.get("min_edit_distance", 2) < 1:
        errs.append("thresholds.min_edit_distance must be >= 1")
    if cfg.get("identity_mode", "simple") not in ("simple", "confusable"):
        errs.append("identity_mode must be 'simple' or 'confusable'")
    if errs:
        raise ConfigError("; ".join(errs))


def totals(cfg: dict[str, Any]) -> dict[str, Any]:
    per_split = {s: sum(cfg["counts"][c][s] for c in cfg["counts"]) for s in SPLITS}
    base = sum(per_split.values())
    d = len(cfg["derivative_profiles"])
    return {"base": base, "per_split": per_split, "derivatives": base * d, "images": base * (1 + d)}


def shrink_config(cfg: dict[str, Any], per_cell: int = 1, derivative_profiles: list[str] | None = None) -> dict[str, Any]:
    """Tiny config for smoke tests: `per_cell` base samples per category and split."""
    out = copy.deepcopy(cfg)
    out["counts"] = {c: {s: per_cell for s in SPLITS} for c in CATEGORIES}
    if derivative_profiles is not None:
        out["derivative_profiles"] = list(derivative_profiles)
        out["derivatives_per_base"] = len(derivative_profiles)
    out["dataset_id"] = cfg["dataset_id"] + "-smoke"
    validate_config(out)
    return out
