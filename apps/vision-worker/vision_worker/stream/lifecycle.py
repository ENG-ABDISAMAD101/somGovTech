"""Track lifecycle: ACTIVE → OCCLUDED → LOST → EXPIRED. Never reuse expired IDs."""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Any


class TrackState(str, Enum):
    ACTIVE = "ACTIVE"
    OCCLUDED = "OCCLUDED"
    LOST = "LOST"
    EXPIRED = "EXPIRED"


@dataclass
class LiveTrack:
    track_id: int
    state: TrackState = TrackState.ACTIVE
    class_name: str = "vehicle"
    bbox: dict[str, float] | None = None
    confidence: float = 0.0
    last_seen_s: float = 0.0
    first_seen_s: float = 0.0
    miss_count: int = 0
    plate: str | None = None
    plate_confidence: float | None = None
    plate_bbox: dict[str, float] | None = None
    plate_evidence_time_s: float | None = None
    plate_evidence_bbox: dict[str, float] | None = None
    tax_status: str | None = None
    frames: list[dict[str, Any]] = field(default_factory=list)


class TrackLifecycle:
    """
    CCTV track bookkeeping on top of ByteTrack IDs.

    - ACTIVE: seen this sample
    - OCCLUDED: missed ≤ occluded_ttl_s
    - LOST: missed ≤ lost_ttl_s
    - EXPIRED: past lost — emit expire once, tombstone ID forever
    """

    def __init__(
        self,
        *,
        occluded_ttl_s: float = 0.75,
        lost_ttl_s: float = 1.5,
        max_frames_kept: int = 120,
    ) -> None:
        self.occluded_ttl_s = occluded_ttl_s
        self.lost_ttl_s = lost_ttl_s
        self.max_frames_kept = max_frames_kept
        self.tracks: dict[int, LiveTrack] = {}
        self.tombstones: set[int] = set()
        self._id_remap: dict[int, int] = {}
        self._next_local_id = 1_000_000

    def _stable_id(self, raw_id: int) -> int:
        if raw_id in self.tombstones:
            # ByteTrack reused an expired ID — allocate a fresh local identity
            if raw_id not in self._id_remap or self._id_remap[raw_id] in self.tombstones:
                self._id_remap[raw_id] = self._next_local_id
                self._next_local_id += 1
            return self._id_remap[raw_id]
        return self._id_remap.get(raw_id, raw_id)

    def observe(
        self,
        *,
        raw_track_id: int,
        media_time_s: float,
        frame_idx: int,
        bbox: dict[str, float],
        confidence: float,
        class_name: str,
    ) -> LiveTrack:
        tid = self._stable_id(int(raw_track_id))
        tr = self.tracks.get(tid)
        if tr is None:
            tr = LiveTrack(
                track_id=tid,
                first_seen_s=media_time_s,
                last_seen_s=media_time_s,
                class_name=class_name,
            )
            self.tracks[tid] = tr
        tr.state = TrackState.ACTIVE
        tr.miss_count = 0
        tr.bbox = bbox
        tr.confidence = confidence
        tr.class_name = class_name or tr.class_name
        tr.last_seen_s = media_time_s
        tr.frames.append(
            {
                "frame": frame_idx,
                "time_s": round(media_time_s, 4),
                "bbox": bbox,
                "confidence": round(confidence, 4),
                "class": tr.class_name,
                "state": TrackState.ACTIVE.value,
            }
        )
        if len(tr.frames) > self.max_frames_kept:
            tr.frames = tr.frames[-self.max_frames_kept :]
        return tr

    def tick(self, media_time_s: float, seen_ids: set[int]) -> list[dict[str, Any]]:
        """Advance lifecycle for tracks not seen this sample. Returns expire events."""
        expired_events: list[dict[str, Any]] = []
        for tid, tr in list(self.tracks.items()):
            if tid in seen_ids:
                continue
            gap = media_time_s - tr.last_seen_s
            prev = tr.state
            if gap <= self.occluded_ttl_s:
                tr.state = TrackState.OCCLUDED
                tr.miss_count += 1
            elif gap <= self.lost_ttl_s:
                tr.state = TrackState.LOST
                tr.miss_count += 1
            else:
                tr.state = TrackState.EXPIRED
                self.tombstones.add(tid)
                # Expire event clears all overlays — UI must drop box/label/tax
                expired_events.append(
                    {
                        "type": "track_expired",
                        "mediaTime_s": round(media_time_s, 4),
                        "track_id": tid,
                        "state": TrackState.EXPIRED.value,
                        "prev_state": prev.value,
                        "plate": None,
                        "tax_status": None,
                        "bbox": None,
                        "plate_bbox": None,
                    }
                )
                del self.tracks[tid]
        return expired_events

    def visible(self) -> list[LiveTrack]:
        return [
            t
            for t in self.tracks.values()
            if t.state in (TrackState.ACTIVE, TrackState.OCCLUDED) and t.bbox
        ]

    def attach_plate(
        self,
        track_id: int,
        *,
        plate: str,
        confidence: float,
        media_time_s: float,
        vehicle_bbox: dict[str, float] | None,
        plate_bbox: dict[str, float] | None,
    ) -> LiveTrack | None:
        tr = self.tracks.get(track_id)
        if tr is None:
            # OCR finished after a short gap — revive as OCCLUDED so the plate can publish
            # before EXPIRED. Never revive tombstoned IDs.
            if track_id in self.tombstones:
                return None
            tr = LiveTrack(
                track_id=track_id,
                state=TrackState.OCCLUDED,
                first_seen_s=media_time_s,
                last_seen_s=media_time_s,
                bbox=vehicle_bbox,
            )
            self.tracks[track_id] = tr
        if tr.state == TrackState.EXPIRED:
            return None
        tr.plate = plate
        tr.plate_confidence = confidence
        tr.plate_bbox = plate_bbox
        if vehicle_bbox:
            tr.bbox = vehicle_bbox
        if tr.plate_evidence_time_s is None:
            tr.plate_evidence_time_s = media_time_s
            tr.plate_evidence_bbox = vehicle_bbox or tr.bbox
        return tr

    def attach_tax(self, track_id: int, tax_status: str | None) -> LiveTrack | None:
        tr = self.tracks.get(track_id)
        if tr is None:
            return None
        status = (tax_status or "").upper() or None
        if status in {"GREEN", "RED"}:
            tr.tax_status = status
        elif status in {"GRAY", "BLUE", "UNKNOWN"}:
            tr.tax_status = None  # UI paints BLUE for unknown
        else:
            tr.tax_status = None
        return tr
