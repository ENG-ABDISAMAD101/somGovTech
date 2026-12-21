"""Confirmed plate → tax status cache with invalidation on plate change / track expiry."""

from __future__ import annotations

import threading
import time
from typing import Callable


TaxResolver = Callable[[str], str | None]


class TaxCache:
    """
    Cache GREEN/RED for confirmed OCR plates.
    Resolver typically hits SOMGOV /vision/tax-lookup or a local map for tests.
    """

    def __init__(self, resolver: TaxResolver | None = None, *, ttl_s: float = 300.0) -> None:
        self.resolver = resolver
        self.ttl_s = ttl_s
        self._by_plate: dict[str, tuple[str | None, float]] = {}
        self._by_track: dict[int, str] = {}
        self._lock = threading.Lock()
        self.hits = 0
        self.misses = 0

    def invalidate_plate(self, plate: str) -> None:
        key = (plate or "").upper().replace(" ", "").replace("-", "")
        with self._lock:
            self._by_plate.pop(key, None)

    def invalidate_track(self, track_id: int) -> None:
        with self._lock:
            self._by_track.pop(track_id, None)

    def clear(self) -> None:
        with self._lock:
            self._by_plate.clear()
            self._by_track.clear()

    def lookup(self, plate: str, track_id: int | None = None) -> str | None:
        key = (plate or "").upper().replace(" ", "").replace("-", "")
        if not key:
            return None
        now = time.time()
        with self._lock:
            cached = self._by_plate.get(key)
            if cached and (now - cached[1]) < self.ttl_s:
                self.hits += 1
                status = cached[0]
                if track_id is not None and status:
                    self._by_track[track_id] = key
                return status
            self.misses += 1
        status = None
        if self.resolver:
            try:
                status = self.resolver(plate)
            except Exception:
                status = None
        if status:
            status = str(status).upper()
            if status not in {"GREEN", "RED"}:
                status = None
        with self._lock:
            self._by_plate[key] = (status, now)
            if track_id is not None:
                self._by_track[track_id] = key
        return status
