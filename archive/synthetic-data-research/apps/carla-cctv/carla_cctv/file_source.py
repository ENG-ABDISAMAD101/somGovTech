"""Optional recorded video source for pipeline tests without a live CARLA server.

Labeled feed_type=recorded. Not a fake live city — requires a real MP4/AVI path.
"""

from __future__ import annotations

import logging
import threading
import time

import cv2
import numpy as np

from .cameras import CCTV_PRESETS, get_preset

log = logging.getLogger("carla_cctv.file")


class FileCctvSession:
    def __init__(self, path: str, width: int = 1920, height: int = 1080, fps: int = 25) -> None:
        self.path = path
        self.width = width
        self.height = height
        self.fps = fps
        self.camera_id = CCTV_PRESETS[0].id
        self.preset = CCTV_PRESETS[0]
        self.source_label = "recorded"
        self.map_name = "file"
        self.error: str | None = None
        self._cap = None
        self._connected = False
        self._frame_lock = threading.Lock()
        self._latest_bgr: np.ndarray | None = None
        self._frame_id = 0
        self._thread: threading.Thread | None = None
        self._stop = False

    @property
    def connected(self) -> bool:
        return self._connected

    def connect(self) -> bool:
        self._cap = cv2.VideoCapture(self.path)
        if not self._cap.isOpened():
            self.error = f"Cannot open recorded video: {self.path}"
            log.error(self.error)
            return False
        self._connected = True
        self.error = None
        self._stop = False
        self._thread = threading.Thread(target=self._loop, daemon=True)
        self._thread.start()
        log.info("Recording source %s", self.path)
        return True

    def set_camera(self, camera_id: str) -> None:
        self.preset = get_preset(camera_id) or CCTV_PRESETS[0]
        self.camera_id = self.preset.id

    def _loop(self) -> None:
        delay = 1.0 / max(1, self.fps)
        while not self._stop and self._cap is not None:
            ok, frame = self._cap.read()
            if not ok:
                self._cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
                continue
            frame = cv2.resize(frame, (self.width, self.height))
            with self._frame_lock:
                self._latest_bgr = frame
                self._frame_id += 1
            time.sleep(delay)

    def tick(self) -> None:
        return

    def get_frame(self) -> tuple[np.ndarray | None, int]:
        with self._frame_lock:
            if self._latest_bgr is None:
                return None, self._frame_id
            return self._latest_bgr.copy(), self._frame_id

    def destroy(self) -> None:
        self._stop = True
        self._connected = False
        if self._cap is not None:
            self._cap.release()
