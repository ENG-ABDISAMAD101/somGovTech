"""Deterministic fictional plate identities and text normalisation.

`normalize_plate`, `OCR_EQUIV` and `ocr_key` mirror packages/shared/src/plate.ts (read-only reference).
A test compares the tables against that file so drift is detected; production code is not touched.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass

import numpy as np

from .spec import (
    CONFUSABLE_LETTERS,
    DIGITS,
    HARD_DIGITS,
    HARD_LETTERS,
    OTHER_SUBTYPES,
    RESERVED_PLATES,
    SIMPLE_LETTERS,
    CategorySpec,
)

OCR_EQUIV = {"O": "0", "Q": "0", "D": "0", "I": "1", "L": "1", "|": "1", "Z": "2", "S": "5", "B": "8", "G": "6", "Y": "M"}


def rng_for(master_seed: int, *parts: object) -> np.random.Generator:
    """Independent, platform-stable RNG stream per (seed, parts). Never uses Python's salted hash()."""
    h = hashlib.sha256(("|".join(str(p) for p in (master_seed, *parts))).encode("utf-8")).digest()
    return np.random.Generator(np.random.PCG64(np.random.SeedSequence(int.from_bytes(h[:16], "big"))))


def normalize_plate(raw: str) -> str:
    return "".join(ch for ch in raw.upper() if ch.isascii() and ch.isalnum())


def ocr_key(raw: str) -> str:
    return "".join(OCR_EQUIV.get(ch, ch) for ch in normalize_plate(raw))


def edit_distance(a: str, b: str) -> int:
    if len(a) < len(b):
        a, b = b, a
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def hard_chars(text: str) -> str:
    """Characters in `text` that OCR commonly confuses (reported, never normalised away)."""
    return "".join(sorted({ch for ch in text.upper() if ch in HARD_LETTERS or ch in HARD_DIGITS}))


@dataclass(frozen=True)
class Identity:
    category: str
    subtype: str | None
    groups: tuple[str, ...]
    exact_text: str  # exactly as rendered: groups joined by ' ' (single line) or '\n' (two lines)
    normalized: str  # alphanumeric only; lookup text
    ocr_key: str  # confusable-folded; comparison only, never ground truth
    hard: str  # confusable characters present in the exact text

    @property
    def lines(self) -> tuple[str, ...]:
        return tuple(self.exact_text.split("\n")) if "\n" in self.exact_text else (self.exact_text,)


def build_identity(spec: CategorySpec, groups: tuple[str, ...], subtype: str | None = None) -> Identity:
    exact = ("\n" if spec.two_line else " ").join(groups)
    norm = normalize_plate(exact)
    return Identity(spec.name, subtype, groups, exact, norm, ocr_key(norm), hard_chars(norm))


def generate_identity(rng: np.random.Generator, spec: CategorySpec, mode: str = "simple") -> Identity:
    letters = SIMPLE_LETTERS if mode == "simple" else CONFUSABLE_LETTERS
    for _ in range(100):
        groups = []
        for pattern in spec.groups:
            pool = letters if pattern[0] == "L" else DIGITS
            groups.append("".join(pool[int(rng.integers(len(pool)))] for _ in pattern))
        if mode == "confusable":
            text = "".join(groups)
            if not any(ch in HARD_LETTERS for ch in text if ch.isalpha()):
                continue
        # a digit group never starts with 0
        groups = [("1" + g[1:]) if g[0] == "0" else g for g in groups]
        subtype = OTHER_SUBTYPES[int(rng.integers(len(OTHER_SUBTYPES)))] if spec.name == "other" else None
        return build_identity(spec, tuple(groups), subtype)
    raise RuntimeError("could not generate an identity")


class IdentityPool:
    """Accepts identities only if text, OCR key and minimum edit distance are all clear of existing ones."""

    def __init__(self, min_distance: int = 2) -> None:
        self.min_distance = min_distance
        self._items: list[tuple[str, Identity]] = []  # (split, identity)

    def conflict(self, ident: Identity) -> str | None:
        if ident.normalized in RESERVED_PLATES:
            return "reserved"
        for split, other in self._items:
            if other.normalized == ident.normalized:
                return "duplicate_text"
            if other.ocr_key == ident.ocr_key:
                return "duplicate_ocr_key"
            if edit_distance(other.normalized, ident.normalized) < self.min_distance:
                return "too_close"
            if edit_distance(other.ocr_key, ident.ocr_key) < self.min_distance:
                return "too_close_key"
        return None

    def add(self, split: str, ident: Identity) -> None:
        self._items.append((split, ident))
