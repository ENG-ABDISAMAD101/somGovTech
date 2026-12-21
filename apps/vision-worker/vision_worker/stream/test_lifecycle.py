"""Fast unit tests for track lifecycle — no YOLO/OCR."""

from __future__ import annotations

from .lifecycle import TrackLifecycle, TrackState


def test_active_occluded_lost_expired_and_no_id_reuse():
    life = TrackLifecycle(occluded_ttl_s=0.5, lost_ttl_s=1.0)
    life.observe(
        raw_track_id=41,
        media_time_s=10.0,
        frame_idx=1,
        bbox={"x": 0.4, "y": 0.2, "w": 0.2, "h": 0.3},
        confidence=0.9,
        class_name="car",
    )
    assert life.tracks[41].state == TrackState.ACTIVE

    # Miss within occluded window
    exp = life.tick(10.3, set())
    assert not exp
    assert life.tracks[41].state == TrackState.OCCLUDED

    # Miss into LOST
    life.tick(10.8, set())
    assert life.tracks[41].state == TrackState.LOST

    # Expire
    exp = life.tick(11.2, set())
    assert len(exp) == 1
    assert exp[0]["track_id"] == 41
    assert exp[0]["bbox"] is None
    assert 41 not in life.tracks
    assert 41 in life.tombstones

    # ByteTrack reuses id 41 → new stable local id
    tr = life.observe(
        raw_track_id=41,
        media_time_s=12.0,
        frame_idx=2,
        bbox={"x": 0.5, "y": 0.2, "w": 0.2, "h": 0.3},
        confidence=0.8,
        class_name="car",
    )
    assert tr.track_id != 41
    assert tr.track_id not in life.tombstones


def test_plate_cleared_on_expire():
    life = TrackLifecycle(occluded_ttl_s=0.2, lost_ttl_s=0.4)
    life.observe(
        raw_track_id=7,
        media_time_s=1.0,
        frame_idx=1,
        bbox={"x": 0.3, "y": 0.2, "w": 0.25, "h": 0.35},
        confidence=0.9,
        class_name="car",
    )
    life.attach_plate(
        7,
        plate="M68801",
        confidence=0.8,
        media_time_s=1.0,
        vehicle_bbox={"x": 0.3, "y": 0.2, "w": 0.25, "h": 0.35},
        plate_bbox={"x": 0.35, "y": 0.4, "w": 0.1, "h": 0.05},
    )
    life.attach_tax(7, "GREEN")
    exp = life.tick(2.0, set())
    assert exp[0]["plate"] is None or exp[0]["type"] == "track_expired"
    # Event should clear overlays
    assert exp[0]["tax_status"] is None
    assert exp[0]["bbox"] is None


if __name__ == "__main__":
    test_active_occluded_lost_expired_and_no_id_reuse()
    test_plate_cleared_on_expire()
    print("lifecycle tests OK")
