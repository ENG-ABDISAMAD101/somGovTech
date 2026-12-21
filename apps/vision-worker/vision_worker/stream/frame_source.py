"""Incremental frame sources — never load the entire video into RAM."""

from __future__ import annotations

import time
from abc import ABC, abstractmethod
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator

import cv2
import numpy as np


@dataclass
class FramePacket:
    frame_idx: int
    media_time_s: float
    wall_time_s: float
    bgr: np.ndarray
    width: int
    height: int
    source_fps: float


class FrameSource(ABC):
    width: int = 0
    height: int = 0
    source_fps: float = 25.0
    duration_s: float | None = None

    @abstractmethod
    def frames(self, *, start_s: float = 0.0, end_s: float | None = None) -> Iterator[FramePacket]:
        ...

    @abstractmethod
    def close(self) -> None:
        ...


class FilePlaybackSource(FrameSource):
    """OpenCV sequential decode of a file. Seeks once to start_s, then reads forward."""

    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        self._cap = cv2.VideoCapture(str(self.path))
        if not self._cap.isOpened():
            raise RuntimeError(f"Cannot open video: {self.path}")
        self.source_fps = float(self._cap.get(cv2.CAP_PROP_FPS) or 25.0)
        self.width = int(self._cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        self.height = int(self._cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
        total = int(self._cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        self.duration_s = (total / self.source_fps) if total > 0 and self.source_fps > 0 else None

    def frames(self, *, start_s: float = 0.0, end_s: float | None = None) -> Iterator[FramePacket]:
        fps = max(1e-3, self.source_fps)
        start_frame = max(0, int(round(start_s * fps)))
        if start_frame > 0:
            self._cap.set(cv2.CAP_PROP_POS_FRAMES, start_frame)
        frame_idx = start_frame
        while True:
            ok, bgr = self._cap.read()
            if not ok or bgr is None:
                break
            media_time_s = frame_idx / fps
            if end_s is not None and media_time_s > end_s:
                break
            h, w = bgr.shape[:2]
            yield FramePacket(
                frame_idx=frame_idx,
                media_time_s=media_time_s,
                wall_time_s=time.perf_counter(),
                bgr=bgr,
                width=w,
                height=h,
                source_fps=fps,
            )
            frame_idx += 1

    def close(self) -> None:
        if self._cap is not None:
            self._cap.release()
            self._cap = None  # type: ignore[assignment]


class LiveCaptureSource(FrameSource):
    """Live camera / RTSP — same packet shape as file playback."""

    def __init__(self, url: str | int) -> None:
        self.url = url
        self._cap = cv2.VideoCapture(url)
        if not self._cap.isOpened():
            raise RuntimeError(f"Cannot open live capture: {url}")
        self.source_fps = float(self._cap.get(cv2.CAP_PROP_FPS) or 15.0) or 15.0
        self.width = int(self._cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        self.height = int(self._cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
        self.duration_s = None
        self._frame_idx = 0
        self._t0 = time.perf_counter()

    def frames(self, *, start_s: float = 0.0, end_s: float | None = None) -> Iterator[FramePacket]:
        # Live ignores start_s; end_s is wall-clock budget if set
        wall_budget_t0 = time.perf_counter()
        while True:
            if end_s is not None and (time.perf_counter() - wall_budget_t0) > end_s:
                break
            ok, bgr = self._cap.read()
            if not ok or bgr is None:
                break
            now = time.perf_counter()
            media_time_s = now - self._t0
            h, w = bgr.shape[:2]
            pkt = FramePacket(
                frame_idx=self._frame_idx,
                media_time_s=media_time_s,
                wall_time_s=now,
                bgr=bgr,
                width=w,
                height=h,
                source_fps=self.source_fps,
            )
            self._frame_idx += 1
            yield pkt

    def close(self) -> None:
        if self._cap is not None:
            self._cap.release()
            self._cap = None  # type: ignore[assignment]
