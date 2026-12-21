"""HTTP session server for streaming CCTV inference (stdlib only)."""

from __future__ import annotations

import json
import os
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import requests

from .engine import StreamSettings, StreamingEngine
from .frame_source import FilePlaybackSource, LiveCaptureSource

SESSIONS: dict[str, dict[str, Any]] = {}
SESSIONS_LOCK = threading.Lock()


def _object_store_root() -> Path:
    env = os.environ.get("VISION_OBJECT_STORE")
    if env:
        return Path(env)
    # apps/vision-worker/vision_worker/stream -> repo root
    return Path(__file__).resolve().parents[4] / "data" / "object-store"


def _scene_video_path(scene_id: str) -> Path:
    root = _object_store_root()
    original = root / "videos" / scene_id / "original.mp4"
    preview = root / "videos" / scene_id / "preview.mp4"
    if original.is_file():
        return original
    if preview.is_file():
        return preview
    raise FileNotFoundError(f"No video for scene {scene_id} under {root}")


def _fetch_registry_plates() -> list[str]:
    api = os.environ.get("SOMGOV_API_URL", "http://127.0.0.1:4000").rstrip("/")
    token = os.environ.get("CV_INGEST_TOKEN") or os.environ.get("VISION_WORKER_TOKEN") or "dev-cv-ingest-token"
    try:
        r = requests.get(
            f"{api}/vision/worker/registry-plates",
            headers={"x-cv-token": token},
            timeout=15,
        )
        if r.ok:
            return list(r.json().get("plates") or [])
    except Exception:
        pass
    return []


def _tax_resolver_factory():
    api = os.environ.get("SOMGOV_API_URL", "http://127.0.0.1:4000").rstrip("/")
    token = os.environ.get("CV_INGEST_TOKEN") or os.environ.get("VISION_WORKER_TOKEN") or "dev-cv-ingest-token"

    def resolve(plate: str) -> str | None:
        try:
            r = requests.post(
                f"{api}/vision/tax-lookup",
                headers={
                    "content-type": "application/json",
                    # Worker token not accepted on tax-lookup — use internal map if API needs JWT.
                    # Prefer registry-plates-only GREEN when plate in registry; API enriches UI.
                },
                json={"plates": [plate]},
                timeout=10,
            )
            # Without JWT this may 401 — fall through
            if r.ok:
                rows = r.json().get("results") or []
                if rows:
                    overlay = rows[0].get("overlayColor") or rows[0].get("taxStatus")
                    if overlay in {"GREEN", "RED"}:
                        return overlay
        except Exception:
            pass
        return None

    # Unused token silences linters when API requires JWT — UI still does tax-lookup.
    _ = token
    return resolve


def _append_event(session_id: str, event: dict[str, Any]) -> None:
    with SESSIONS_LOCK:
        sess = SESSIONS.get(session_id)
        if not sess:
            return
        sess["events"].append(event)
        sess["metrics"] = event.get("metrics") or sess.get("metrics")
        if event.get("type") == "session_end":
            sess["done"] = True
        # Bound event buffer
        if len(sess["events"]) > 5000:
            sess["events"] = sess["events"][-3000:]
        sess["cv"].notify_all()


def _run_session(session_id: str) -> None:
    with SESSIONS_LOCK:
        sess = SESSIONS[session_id]
    try:
        settings = StreamSettings(
            sample_fps=float(sess.get("sampleFps") or 2.0),
            imgsz=int(sess.get("imgsz") or 512),
            target_delay_s=float(sess.get("delay_s") or 2.0),
            source_label=sess["source"],
        )
        if sess["source"] == "live":
            source = LiveCaptureSource(sess["url"])
        else:
            source = FilePlaybackSource(sess["video_path"])
        registry = sess.get("registry_plates") or _fetch_registry_plates()
        engine = StreamingEngine(
            source,
            settings=settings,
            registry_plates=registry,
            tax_resolver=_tax_resolver_factory(),
            on_event=lambda ev: _append_event(session_id, ev),
        )
        with SESSIONS_LOCK:
            sess["engine"] = engine
        engine.run(
            start_s=float(sess.get("start_s") or 0.0),
            end_s=sess.get("end_s"),
            realtime=bool(sess.get("realtime", True)),
            max_wall_s=sess.get("max_wall_s"),
        )
    except Exception as exc:  # noqa: BLE001
        _append_event(
            session_id,
            {"type": "error", "message": str(exc), "mediaTime_s": 0, "establishes_violation": False},
        )
        with SESSIONS_LOCK:
            if session_id in SESSIONS:
                SESSIONS[session_id]["done"] = True
                SESSIONS[session_id]["cv"].notify_all()


class Handler(BaseHTTPRequestHandler):
    server_version = "SOMGOVStream/1.0"

    def log_message(self, fmt: str, *args: Any) -> None:
        print(f"[stream] {self.address_string()} {fmt % args}", flush=True)

    def _json(self, code: int, body: dict[str, Any]) -> None:
        raw = json.dumps(body).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(raw)

    def _read_json(self) -> dict[str, Any]:
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0:
            return {}
        return json.loads(self.rfile.read(n).decode("utf-8"))

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, x-cv-ingest-token")
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        parts = [p for p in parsed.path.split("/") if p]
        if parsed.path in {"/health", "/"}:
            return self._json(200, {"ok": True, "service": "vision-stream"})
        if len(parts) == 3 and parts[0] == "sessions" and parts[2] == "events":
            return self._sse_events(parts[1], parse_qs(parsed.query))
        if len(parts) == 3 and parts[0] == "sessions" and parts[2] == "metrics":
            with SESSIONS_LOCK:
                sess = SESSIONS.get(parts[1])
                if not sess:
                    return self._json(404, {"error": "session not found"})
                engine = sess.get("engine")
                metrics = engine.metrics.as_dict() if engine else sess.get("metrics") or {}
                return self._json(
                    200,
                    {
                        "sessionId": parts[1],
                        "done": sess.get("done", False),
                        "delay_s": sess.get("delay_s"),
                        "source": sess.get("source"),
                        "metrics": metrics,
                    },
                )
        return self._json(404, {"error": "not found"})

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        parts = [p for p in parsed.path.split("/") if p]
        body = self._read_json()
        if parsed.path == "/sessions":
            return self._create_session(body)
        if len(parts) == 3 and parts[0] == "sessions" and parts[2] == "cursor":
            return self._set_cursor(parts[1], body)
        if len(parts) == 3 and parts[0] == "sessions" and parts[2] == "stop":
            with SESSIONS_LOCK:
                sess = SESSIONS.get(parts[1])
                if not sess:
                    return self._json(404, {"error": "session not found"})
                eng = sess.get("engine")
                if eng:
                    eng.stop()
            return self._json(200, {"ok": True})
        return self._json(404, {"error": "not found"})

    def _create_session(self, body: dict[str, Any]) -> None:
        scene_id = body.get("sceneId")
        camera_url = body.get("url") or body.get("cameraUrl")
        source = "live" if camera_url and not scene_id else "recorded"
        session_id = f"vsess-{uuid.uuid4()}"
        delay_s = float(body.get("delay_s") or body.get("targetDelayS") or 2.0)
        try:
            video_path = str(_scene_video_path(str(scene_id))) if scene_id else None
        except FileNotFoundError as exc:
            return self._json(404, {"error": str(exc)})
        if source == "live" and not camera_url:
            return self._json(400, {"error": "url required for live session"})
        if source == "recorded" and not video_path:
            return self._json(400, {"error": "sceneId required for recorded session"})

        cv = threading.Condition()
        sess = {
            "id": session_id,
            "source": source,
            "sceneId": scene_id,
            "url": camera_url,
            "video_path": video_path,
            "delay_s": delay_s,
            "sampleFps": float(body.get("sampleFps") or 2.0),
            "imgsz": int(body.get("imgsz") or 512),
            "start_s": float(body.get("start_s") or 0.0),
            "end_s": body.get("end_s"),
            "realtime": bool(body.get("realtime", True)),
            "max_wall_s": body.get("max_wall_s"),
            "events": [],
            "done": False,
            "cv": cv,
            "engine": None,
            "metrics": None,
            "registry_plates": body.get("registry_plates"),
        }
        with SESSIONS_LOCK:
            SESSIONS[session_id] = sess
        threading.Thread(target=_run_session, args=(session_id,), daemon=True).start()
        return self._json(
            201,
            {
                "sessionId": session_id,
                "source": source,
                "delay_s": delay_s,
                "sampleFps": sess["sampleFps"],
                "establishes_violation": False,
            },
        )

    def _set_cursor(self, session_id: str, body: dict[str, Any]) -> None:
        with SESSIONS_LOCK:
            sess = SESSIONS.get(session_id)
            if not sess:
                return self._json(404, {"error": "session not found"})
            eng = sess.get("engine")
        t = float(body.get("mediaTime_s") or body.get("t") or 0.0)
        if eng:
            eng.set_cursor(t)
        return self._json(200, {"ok": True, "mediaTime_s": t})

    def _sse_events(self, session_id: str, qs: dict[str, list[str]]) -> None:
        with SESSIONS_LOCK:
            sess = SESSIONS.get(session_id)
        if not sess:
            return self._json(404, {"error": "session not found"})
        after = int((qs.get("after") or ["0"])[0])
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        idx = after
        try:
            while True:
                with sess["cv"]:
                    while idx >= len(sess["events"]) and not sess.get("done"):
                        sess["cv"].wait(timeout=1.0)
                        break
                    batch = sess["events"][idx:]
                    done = sess.get("done", False)
                for ev in batch:
                    raw = json.dumps(ev)
                    self.wfile.write(f"data: {raw}\n\n".encode("utf-8"))
                    self.wfile.flush()
                    idx += 1
                if done and idx >= len(sess["events"]):
                    self.wfile.write(b"event: end\ndata: {}\n\n")
                    self.wfile.flush()
                    break
                time.sleep(0.05)
        except (BrokenPipeError, ConnectionResetError):
            return


def main(host: str = "127.0.0.1", port: int | None = None) -> int:
    port = int(port or os.environ.get("VISION_STREAM_PORT") or 8091)
    server = ThreadingHTTPServer((host, port), Handler)
    print(f"vision stream server on http://{host}:{port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
