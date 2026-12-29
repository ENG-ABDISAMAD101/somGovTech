#!/usr/bin/env python3
"""Headless logic smoke (no OpenGL / no C++ compiler required)."""
from __future__ import annotations

import math
import sys


def idm_accel(v: float, v_lead: float, gap: float, v0: float = 13.0) -> float:
    T, a, b, s0 = 1.4, 1.2, 2.0, 2.5
    gap = max(gap, 0.1)
    dv = v - v_lead
    s_star = s0 + max(0.0, v * T + (v * dv) / (2.0 * math.sqrt(a * b)))
    free = 1.0 - (max(v, 0.0) / v0) ** 4
    interact = -((s_star / gap) ** 2)
    return max(-8.0, min(a, a * (free + interact)))


def project(lon: float, lat: float, lon0: float = 45.3182, lat0: float = 2.0469):
    x = (lon - lon0) * 111320.0 * 0.9992 * math.cos(math.radians(lat0))
    z = -((lat - lat0) * 110540.0)
    return x, 0.0, z


def main() -> int:
    fails = 0

    # Free-road accel should be positive when below desired speed
    a_free = idm_accel(5.0, 5.0, 40.0)
    if a_free <= 0:
        print("FAIL free-road accel", a_free)
        fails += 1
    else:
        print("OK free-road accel", round(a_free, 3))

    # Close gap should brake
    a_brake = idm_accel(12.0, 2.0, 4.0)
    if a_brake >= 0:
        print("FAIL close-gap brake", a_brake)
        fails += 1
    else:
        print("OK close-gap brake", round(a_brake, 3))

    # Flat Mogadishu projection — KM4 at origin-ish
    x, y, z = project(45.3182, 2.0469)
    if abs(x) > 1e-6 or abs(z) > 1e-6 or y != 0.0:
        print("FAIL KM4 origin", x, y, z)
        fails += 1
    else:
        print("OK KM4 origin flat")

    # Airport south of KM4 → +z in our convention (lat smaller → -(-) = +z? lat smaller means z = -((smaller-lat0)*..) = positive)
    _, y2, z2 = project(45.3095, 2.028)
    if y2 != 0.0:
        print("FAIL flat airport y", y2)
        fails += 1
    else:
        print("OK airport flat y=0 z=", round(z2, 1))

    # Simple 1-lane ring: agents should not overlap below 3m after settling
    n, length = 8, 200.0
    s = [i * (length / n) for i in range(n)]
    v = [10.0] * n
    dt = 1.0 / 120.0
    for _ in range(1200):
        for i in range(n):
            lead = (i + 1) % n
            gap = (s[lead] - s[i] - 5.0) if lead != i else length
            if gap <= 0:
                gap += length
            acc = idm_accel(v[i], v[lead], gap)
            v[i] = max(0.0, v[i] + acc * dt)
            s[i] = (s[i] + v[i] * dt) % length
    overlaps = 0
    for i in range(n):
        for j in range(i + 1, n):
            d = abs(s[i] - s[j])
            d = min(d, length - d)
            if d < 3.0:
                overlaps += 1
    if overlaps:
        print("FAIL overlaps", overlaps)
        fails += 1
    else:
        print("OK ring no overlaps")

    if fails:
        print("SMOKE_LOGIC FAILED", fails)
        return 1
    print("SMOKE_LOGIC PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
