"""Stdlib CV HTTP server for environments that block pydantic/FastAPI natives.

Supports live plate detection (learned ONNX detector, plate_detector.py) + OCR via RapidOCR.
Never invents a plate when detection or OCR fails. Simulated demo output exists only when
CV_ALLOW_SIMULATED=1, is always labelled source="simulated", and is never ingested.
"""

from __future__ import annotations

import json
import os
import re
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[2]


def _load_dotenv() -> None:
    """Load repo-root .env so CV_INGEST_TOKEN matches the API (force CV_* keys)."""
    env_path = ROOT / ".env"
    if not env_path.is_file():
        return
    try:
        for raw in env_path.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            key = key.strip()
            value = value.strip().strip('"').strip("'")
            if not key:
                continue
            if key.startswith("CV_") or key == "OCR_CONFIDENCE_THRESHOLD" or key not in os.environ:
                os.environ[key] = value
    except Exception:
        pass


_load_dotenv()

THRESHOLD = float(os.getenv("OCR_CONFIDENCE_THRESHOLD", "0.75"))
# Prefer CV_PORT — generic PORT is often 3000/4000 from web/api shells
PORT = int(os.getenv("CV_PORT") or os.getenv("CV_SERVICE_PORT") or "8000")
INGEST_TOKEN = (os.getenv("CV_INGEST_TOKEN") or "dev-cv-ingest-token").strip()
DEFAULT_TOKEN = "dev-cv-ingest-token"
ALLOW_SIMULATED = os.getenv("CV_ALLOW_SIMULATED", "0").strip().lower() in {"1", "true", "yes"}
SIM_DISABLED = {
    "error": "Simulated detections are disabled",
    "hint": "Set CV_ALLOW_SIMULATED=1 for a labelled demo. Real detection uses /detect/frame or /detect/upload.",
}


def _token_ok(token: str | None) -> bool:
    got = (token or "").strip()
    expected = INGEST_TOKEN or DEFAULT_TOKEN
    if not got:
        # Local demo: allow missing header when using the default shared token
        return expected == DEFAULT_TOKEN
    return got == expected


def sample(source: str = "simulated", plate: str = "MGD-4821") -> dict:
    """Demo-only fixture. Always labelled simulated, whatever `source` the caller asked for."""
    return {
        "plate": plate,
        "vehicleClass": "car",
        "detectionConfidence": 0.94,
        "ocrConfidence": 0.91,
        "source": "simulated",
        "note": "SIMULATED / DEMO fixture from the stdlib CV adapter, not real inference. Never ingest this.",
        "establishesViolation": False,
        "trackId": "trk-demo-1",
    }


def _parse_multipart(body: bytes, content_type: str) -> dict[str, bytes]:
    """Minimal multipart parser for a single uploaded file field."""
    match = re.search(r"boundary=(.+)", content_type, flags=re.I)
    if not match:
        return {}
    boundary = match.group(1).strip().strip('"').encode()
    parts = body.split(b"--" + boundary)
    files: dict[str, bytes] = {}
    for part in parts:
        if b"Content-Disposition" not in part:
            continue
        header, _, payload = part.partition(b"\r\n\r\n")
        if not payload:
            continue
        payload = payload.rstrip(b"\r\n")
        if payload.endswith(b"--"):
            payload = payload[:-2]
        name_match = re.search(br'name="([^"]+)"', header)
        if not name_match:
            continue
        name = name_match.group(1).decode("utf-8", errors="ignore")
        if b"filename=" in header:
            files[name] = payload.lstrip(b"\r\n")
        else:
            files[name] = payload
    return files


def read_frame(file_bytes: bytes, crop: bool = False) -> dict:
    suffix = ".jpg"
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as handle:
        handle.write(file_bytes)
        path = Path(handle.name)
    try:
        from plate_vision import read_plates_from_path, summarize_result

        detections, debug = read_plates_from_path(path, fast=True, crop=crop)
        summary = summarize_result(detections, debug)
        best = detections[0] if detections else None
        payload_dets = [
            {
                "plate": d.plate,
                "ocrConfidence": d.ocr_confidence,
                "bbox": d.bbox,
                "note": d.note,
                "detector": d.detector,
                "detectionConfidence": d.detection_confidence,
                "rawText": d.raw_text,
                "formatStatus": d.format_status,
                "normalizedFull": d.normalized_full,
                "headerText": d.header_text,
                "parseStatus": d.parse_status,
                "reviewReasons": d.review_reasons,
            }
            for d in detections
        ]
        return {
            "found": bool(best),
            "plate": best.plate if best else "",
            "ocrConfidence": best.ocr_confidence if best else 0.0,
            "source": "live",
            "note": (
                f"CV multi-plate — {len(detections)} lock(s)."
                if detections
                else f"No plate locks (plateDetector status={(debug.get('plateDetector') or {}).get('status')}). "
                "An empty result is not evidence that the vehicle is unregistered."
            ),
            "cameraId": "live-cam",
            "establishesViolation": False,
            "debug": debug,
            "detections": payload_dets,
            "vehicleClass": "car",
            "detector": debug.get("detector"),
            "plateDetectorStatus": (debug.get("plateDetector") or {}).get("status"),
            **summary,
            # Real learned-detector confidence; 0.0 when the heuristic located it (not measured) or nothing was found.
            "detectionConfidence": (best.detection_confidence or 0.0) if best else 0.0,
        }
    except Exception as exc:
        return {
            "found": False,
            "plate": "",
            "ocrConfidence": 0.0,
            "source": "live",
            "note": f"CV frame OCR failed: {exc}",
            "cameraId": "live-cam",
            "establishesViolation": False,
            "debug": {"error": str(exc)},
            "detections": [],
        }
    finally:
        path.unlink(missing_ok=True)


class Handler(BaseHTTPRequestHandler):
    def _json(self, code: int, body: dict) -> None:
        raw = json.dumps(body).encode("utf-8")
        try:
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
        except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError, OSError):
            # Client aborted (live scan moved on) — ignore
            return

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        path = urlparse(self.path).path
        if path == "/health":
            yolo = False
            opencv = False
            try:
                import cv2  # noqa: F401

                opencv = True
            except Exception:
                opencv = False
            import plate_detector as pdet
            return self._json(
                200,
                {
                    "ok": True,
                    "service": "somgov-cv-stdlib",
                    "yolo": yolo,
                    "opencv": opencv,
                    "threshold": THRESHOLD,
                    "plateDetector": {
                        "mode": pdet.detector_mode(),
                        "modelPresent": pdet.model_present(),
                        "model": str(pdet.default_model_path()),
                        "heuristicFallback": pdet.heuristic_fallback_enabled(),
                        "thresholdsValidated": False,
                    },
                    "simulatedAllowed": ALLOW_SIMULATED,
                },
            )
        if path == "/detect/sample":
            if not ALLOW_SIMULATED:
                return self._json(409, SIM_DISABLED)
            return self._json(200, sample())
        return self._json(404, {"error": "not found"})

    def do_POST(self) -> None:  # noqa: N802
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length else b""
        path = urlparse(self.path).path
        content_type = self.headers.get("Content-Type", "")
        token = self.headers.get("x-cv-token")

        if path in {"/detect/frame", "/detect/upload"}:
            if not _token_ok(token):
                return self._json(
                    401,
                    {
                        "error": "Bad CV token",
                        "hint": "Set the same CV_INGEST_TOKEN in repo .env for API and CV, then restart both",
                    },
                )
            files = _parse_multipart(raw, content_type) if "multipart/" in content_type else {}
            frame = files.get("file") or files.get("frame")
            if not frame:
                return self._json(400, {"error": "file required"})
            result = read_frame(frame, crop=files.get("mode", b"").strip() == b"crop")
            if path == "/detect/upload":
                return self._json(
                    200,
                    {
                        "plate": result.get("plate") or "",
                        "vehicleClass": result.get("vehicleClass", "car"),
                        "detectionConfidence": result.get("detectionConfidence", 0.0),
                        "ocrConfidence": result.get("ocrConfidence", 0.0),
                        "source": result.get("source", "live"),
                        "note": result.get("note", ""),
                        "establishesViolation": False,
                        "trackId": "trk-plate-ocr" if result.get("plate") else None,
                    },
                )
            return self._json(200, result)

        try:
            body = json.loads(raw.decode("utf-8") or "{}")
        except json.JSONDecodeError:
            body = {}
        if path == "/ingest":
            # Simulated detections must never enter real ingestion.
            return self._json(409, {**SIM_DISABLED, "error": "Simulated ingestion is disabled"})
        if path == "/detect":
            if not ALLOW_SIMULATED:
                return self._json(409, SIM_DISABLED)
            return self._json(200, sample(body.get("source", "simulated"), body.get("plateHint") or "MGD-4821"))
        return self._json(404, {"error": "not found"})

    def log_message(self, format: str, *args) -> None:  # noqa: A003
        print("%s - %s" % (self.address_string(), format % args))


if __name__ == "__main__":
    # Warm RapidOCR once so the first live frame is not a cold-start stall
    try:
        from plate_vision import _ocr_rapid
        import numpy as np

        blank = np.zeros((64, 160, 3), dtype=np.uint8)
        _ocr_rapid([("warm", blank)], early_exit=False)
        print("RapidOCR engine warmed (rec-only live path)")
    except Exception as exc:
        print(f"RapidOCR warm skipped: {exc}")

    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"SOMGOV CV stdlib listening on {PORT} (OpenCV plate OCR · fast live)")
    server.serve_forever()
