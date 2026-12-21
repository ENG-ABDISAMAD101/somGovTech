"""Real-time CCTV streaming inference — shared by file playback and live capture."""

from .engine import StreamingEngine, StreamSettings
from .lifecycle import TrackState

__all__ = ["StreamingEngine", "StreamSettings", "TrackState"]
