"""Fixed pole CCTV presets for Town10HD / Town03 junctions.

feed_type is always `simulated` for CARLA Unreal frames (never fake `live`).
Coordinates are junction-biased; the session snaps to nearest spawn + height.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class CctvPreset:
    id: str
    name: str
    district: str
    feed_type: str  # simulated for CARLA
    # Approximate world XY used to pick nearest spawn / junction
    x: float
    y: float
    z: float
    pitch: float  # -15..-20 look-down
    yaw: float  # absolute fallback yaw if spawn snap fails
    roll: float = 0.0  # MUST stay 0
    fov: float = 65.0
    height_hint: float = 6.5
    # Offsets relative to nearest spawn when mounting
    lateral_m: float = 1.2
    along_m: float = -8.0
    yaw_offset: float = 0.0  # added to road forward yaw


# Each dropdown camera = one fixed pole Transform (roll=0).
CCTV_PRESETS: list[CctvPreset] = [
    CctvPreset("cam-km4", "KM4 North", "Hodan", "simulated", -46.0, 28.0, 6.5, -18.0, 40.0, fov=65.0, along_m=-12.0),
    CctvPreset("cam-maka", "Maka al Mukarama", "Hodan", "simulated", -80.0, 10.0, 6.5, -17.0, 55.0, fov=68.0, lateral_m=-1.5),
    CctvPreset("cam-airport", "Airport Gate", "Wadajir", "simulated", -20.0, -60.0, 6.8, -16.0, 20.0, fov=70.0),
    CctvPreset("cam-bakara", "Bakara Approach", "Hodan", "simulated", -10.0, 5.0, 6.5, -18.0, 0.0, fov=62.0, along_m=-10.0),
    CctvPreset("cam-sayidka", "Sayidka", "Hodan", "simulated", 15.0, 45.0, 6.5, -17.0, 15.0, fov=65.0),
    CctvPreset("cam-lido", "Lido", "Abdiaziz", "simulated", 55.0, 20.0, 6.5, -18.0, -30.0, fov=66.0, lateral_m=1.8),
]


def get_preset(camera_id: str) -> CctvPreset | None:
    for p in CCTV_PRESETS:
        if p.id == camera_id:
            return p
    return CCTV_PRESETS[0] if CCTV_PRESETS else None
