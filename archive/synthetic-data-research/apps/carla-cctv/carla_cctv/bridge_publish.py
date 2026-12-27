"""Publish ANPR events from CARLA bridge → SOMGOV API.

Uses source=simulated and x-cv-token. Never posts to production tax mutation APIs.
Deduplicates by (cameraId, trackId, plate) within a cooldown window.
"""

from __future__ import annotations

import base64
import logging
import os
import time
from typing import Any

import cv2
import numpy as np
import urllib.error
import urllib.request
import json

log = logging.getLogger("carla_cctv.bridge_publish")


class EventDeduper:
    def __init__(self, cooldown_s: float = 12.0) -> None:
        self.cooldown_s = cooldown_s
        self._last: dict[str, float] = {}

    def allow(self, key: str) -> bool:
        now = time.time()
        prev = self._last.get(key, 0.0)
        if now - prev < self.cooldown_s:
            return False
        self._last[key] = now
        return True


class SomgovPublisher:
    def __init__(
        self,
        api_url: str | None = None,
        cv_token: str | None = None,
        camera_id: str = "cam-cctv-01",
    ) -> None:
        self.api_url = (api_url or os.environ.get("SOMGOV_API_URL") or "").rstrip("/")
        self.cv_token = cv_token or os.environ.get("CV_INGEST_TOKEN") or "dev-cv-ingest-token"
        self.camera_id = camera_id
        self.deduper = EventDeduper()
        self.last_error: str | None = None

    @property
    def configured(self) -> bool:
        return bool(self.api_url)

    def _post(self, path: str, payload: dict[str, Any]) -> dict[str, Any] | None:
        if not self.api_url:
            self.last_error = "SOMGOV_API_URL not set"
            return None
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            f"{self.api_url}{path}",
            data=data,
            headers={
                "Content-Type": "application/json",
                "x-cv-token": self.cv_token,
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                body = resp.read().decode("utf-8")
                return json.loads(body) if body else {}
        except urllib.error.HTTPError as exc:
            self.last_error = f"HTTP {exc.code}: {exc.read()[:300]!r}"
            log.warning("publish failed: %s", self.last_error)
            return None
        except Exception as exc:  # noqa: BLE001
            self.last_error = str(exc)
            log.warning("publish failed: %s", exc)
            return None

    @staticmethod
    def _jpeg_b64(bgr: np.ndarray | None, quality: int = 72) -> str | None:
        if bgr is None or bgr.size == 0:
            return None
        ok, buf = cv2.imencode(".jpg", bgr, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
        if not ok:
            return None
        return base64.b64encode(buf.tobytes()).decode("ascii")

    def heartbeat(self, *, fps: float | None = None, frame_bgr: np.ndarray | None = None, metrics: dict | None = None) -> bool:
        payload: dict[str, Any] = {"connected": True, "metrics": metrics or {}}
        if fps is not None:
            payload["fps"] = fps
        if frame_bgr is not None:
            b64 = self._jpeg_b64(frame_bgr, quality=55)
            if b64:
                payload["frameBase64"] = b64
                payload["frameMime"] = "image/jpeg"
        return self._post(f"/carla/cameras/{self.camera_id}/heartbeat", payload) is not None

    def publish_anpr(
        self,
        *,
        plate: str,
        ocr_confidence: float,
        ocr_status: str,
        track_id: int | str,
        vehicle_class: str,
        detection_confidence: float,
        frame_bgr: np.ndarray | None = None,
        crop_bgr: np.ndarray | None = None,
        latencies_ms: dict[str, float] | None = None,
    ) -> bool:
        if ocr_status != "OK":
            key = f"{self.camera_id}:{track_id}:{ocr_status}"
        else:
            key = f"{self.camera_id}:{track_id}:{plate}"
        if not self.deduper.allow(key):
            return False
        payload: dict[str, Any] = {
            "cameraId": self.camera_id,
            "recognizedPlate": plate,
            "ocrConfidence": float(ocr_confidence),
            "ocrStatus": ocr_status,
            "vehicleTrackingId": str(track_id),
            "vehicleClass": vehicle_class,
            "detectionConfidence": float(detection_confidence),
            "source": "simulated",
            "latenciesMs": latencies_ms or {},
            "ingestToDetections": ocr_status == "OK",
        }
        fb = self._jpeg_b64(frame_bgr, quality=60)
        if fb:
            payload["frameBase64"] = fb
        cb = self._jpeg_b64(crop_bgr, quality=80)
        if cb:
            payload["plateCropBase64"] = cb
        return self._post("/carla/anpr/events", payload) is not None

    def seed_sim_registry(self) -> dict[str, Any] | None:
        return self._post("/carla/sim/seed", {})
