"""Unit tests for EventDeduper (no Mongo / CARLA)."""

from __future__ import annotations

import time

from bridge_publish import EventDeduper


def test_cooldown_blocks_same_key():
    d = EventDeduper(cooldown_s=1.0)
    assert d.allow("a") is True
    assert d.allow("a") is False


def test_different_keys_independent():
    d = EventDeduper(cooldown_s=5.0)
    assert d.allow("cam:1:MOG-1024") is True
    assert d.allow("cam:1:MOG-2045") is True
    assert d.allow("cam:2:MOG-1024") is True


def test_allows_after_cooldown():
    d = EventDeduper(cooldown_s=0.2)
    assert d.allow("x") is True
    time.sleep(0.25)
    assert d.allow("x") is True


if __name__ == "__main__":
    test_cooldown_blocks_same_key()
    test_different_keys_independent()
    test_allows_after_cooldown()
    print("dedupe_test OK")
