"""CARLA CCTV HTTP + WebSocket bridge.

Endpoints:
  GET  /health
  GET  /cameras
  GET  /stream                 MJPEG (active camera)
  GET  /stream/<camera_id>    switch + MJPEG
  GET  /detections            JSON snapshot
  GET  /ws                    WebSocket detections JSON
  POST /camera/<camera_id>
  POST /weather/<name>        sunny|dusk|night|rain

When CARLA is offline the MJPEG shows a black "CARLA offline" slate only —
never a fake city / rectangle cars / recorded demo loop.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import urlparse

import cv2
import numpy as np

from .cameras import CCTV_PRESETS
from .carla_world import WEATHER_PRESETS, CarlaCctvSession
from .detect import Detector, detections_payload

log = logging.getLogger("carla_cctv.server")


def offline_slate(message: str, width: int = 1280, height: int = 720) -> np.ndarray:
    """Honest offline frame — black + text. Not a city."""
    slate = np.zeros((height, width, 3), dtype=np.uint8)
    cv2.putText(slate, "CARLA offline", (48, 120), cv2.FONT_HERSHEY_SIMPLEX, 2.0, (240, 240, 240), 3)
    cv2.putText(slate, message[:110], (48, 190), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (90, 90, 255), 2)
    cv2.putText(
        slate,
        "Start: CarlaUE4.exe -quality-level=Epic -windowed -ResX=1280 -ResY=720",
        (48, 250),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.55,
        (170, 170, 170),
        1,
    )
    cv2.putText(
        slate,
        "Then: python -m carla_cctv.server --mode carla --vehicles 60",
        (48, 290),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.55,
        (170, 170, 170),
        1,
    )
    return slate


class Runtime:
    def __init__(self, session: CarlaCctvSession, detector: Detector) -> None:
        self.session = session
        self.detector = detector
        self._dets: list = []
        self._gt: list = []
        self._meta: dict[str, Any] = {}
        self._lock = threading.Lock()
        self._stop = False
        self._ws_clients: list[Any] = []
        self._thread = threading.Thread(target=self._loop, daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stop = True
        self.session.destroy()

    def _loop(self) -> None:
        last_id = -1
        while not self._stop:
            if self.session.connected:
                try:
                    self.session.tick()
                except Exception as exc:  # noqa: BLE001
                    log.debug("tick: %s", exc)
                    self.session.error = f"CARLA offline — tick failed: {exc}"
                    self.session._connected = False

            frame, fid = self.session.get_frame()
            if frame is None or fid == last_id:
                time.sleep(0.01)
                continue
            last_id = fid
            dets = self.detector.infer(frame)
            gt = []
            try:
                gt = self.session.project_vehicle_boxes()
            except Exception:  # noqa: BLE001
                gt = []
            # Prefer YOLO track boxes; attach GT speed when IoU matches
            dets = self.detector.merge_gt_speed(dets, gt)
            meta = {
                "frame_id": fid,
                "camera_id": self.session.camera_id,
                "camera_name": self.session.preset.name,
                "source": self.session.source_label if self.session.connected else "offline",
                "map": getattr(self.session, "map_name", ""),
                "weather": getattr(self.session, "weather_name", ""),
                "detector": self.detector.status,
                "ts": time.time(),
                "width": frame.shape[1],
                "height": frame.shape[0],
                "connected": self.session.connected,
            }
            payload = detections_payload(dets, meta)
            payload["gt_boxes"] = gt
            with self._lock:
                self._dets = dets
                self._gt = gt
                self._meta = meta
            self._broadcast(payload)
            time.sleep(0.001)

    def _broadcast(self, payload: dict[str, Any]) -> None:
        dead = []
        raw = json.dumps(payload)
        for client in list(self._ws_clients):
            try:
                client.send(raw)
            except Exception:  # noqa: BLE001
                dead.append(client)
        for c in dead:
            try:
                self._ws_clients.remove(c)
            except ValueError:
                pass

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            payload = detections_payload(list(self._dets), dict(self._meta))
            payload["gt_boxes"] = list(self._gt)
            return payload

    def jpeg(self) -> bytes | None:
        frame, _ = self.session.get_frame()
        if frame is None or not self.session.connected:
            msg = self.session.error or "CARLA offline"
            frame = offline_slate(msg)
        ok, buf = cv2.imencode(".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
        return buf.tobytes() if ok else None


def health_dict(runtime: Runtime) -> dict[str, Any]:
    return {
        "ok": True,
        "connected": runtime.session.connected,
        "source": runtime.session.source_label if runtime.session.connected else "offline",
        "camera_id": runtime.session.camera_id,
        "error": runtime.session.error,
        "detector": runtime.detector.status,
        "map": getattr(runtime.session, "map_name", ""),
        "weather": getattr(runtime.session, "weather_name", ""),
        "vehicles": len(getattr(runtime.session, "vehicles", [])),
        "carla_host": getattr(runtime.session, "host", os.getenv("CARLA_HOST", "127.0.0.1")),
        "carla_port": getattr(runtime.session, "port", int(os.getenv("CARLA_PORT", "2000"))),
    }


def run_flask(runtime: Runtime, bind: str, http_port: int) -> None:
    from flask import Flask, Response, jsonify, request
    from flask_cors import CORS

    app = Flask(__name__)
    CORS(app)

    @app.get("/health")
    def health():
        return jsonify(health_dict(runtime))

    @app.get("/cameras")
    def cameras():
        return jsonify(
            {
                "cameras": [
                    {
                        "id": p.id,
                        "name": p.name,
                        "district": p.district,
                        "feedType": "simulated",
                    }
                    for p in CCTV_PRESETS
                ]
            }
        )

    @app.route("/camera/<camera_id>", methods=["POST", "GET"])
    def set_camera(camera_id: str):
        runtime.session.set_camera(camera_id)
        return jsonify({"ok": True, "camera_id": runtime.session.camera_id})

    @app.route("/weather/<name>", methods=["POST", "GET"])
    def set_weather(name: str):
        if name not in WEATHER_PRESETS:
            return jsonify({"ok": False, "error": f"unknown weather; use {list(WEATHER_PRESETS)}"}), 400
        runtime.session.set_weather(name)
        return jsonify({"ok": True, "weather": runtime.session.weather_name})

    @app.get("/detections")
    def detections():
        return jsonify(runtime.snapshot())

    def mjpeg():
        def gen():
            while True:
                jpg = runtime.jpeg()
                if jpg:
                    yield b"--frame\r\nContent-Type: image/jpeg\r\n\r\n" + jpg + b"\r\n"
                time.sleep(0.04)

        return Response(gen(), mimetype="multipart/x-mixed-replace; boundary=frame")

    @app.get("/stream")
    def stream():
        cam = request.args.get("camera")
        if cam:
            runtime.session.set_camera(cam)
        return mjpeg()

    @app.get("/stream/<camera_id>")
    def stream_cam(camera_id: str):
        runtime.session.set_camera(camera_id)
        return mjpeg()

    try:
        from flask_sock import Sock

        sock = Sock(app)

        @sock.route("/ws")
        def ws(ws):  # type: ignore
            runtime._ws_clients.append(ws)
            try:
                while True:
                    # Keepalive / allow client pings
                    msg = ws.receive(timeout=30)
                    if msg is None:
                        break
            finally:
                if ws in runtime._ws_clients:
                    runtime._ws_clients.remove(ws)
    except Exception as exc:  # noqa: BLE001
        log.warning("WebSocket /ws unavailable (%s) — use /detections poll", exc)

    log.info("Flask CARLA CCTV on http://%s:%s/stream", bind, http_port)
    app.run(host=bind, port=http_port, threaded=True, use_reloader=False)


def run_stdlib(runtime: Runtime, bind: str, http_port: int) -> None:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args) -> None:  # noqa: A003
            log.debug("%s - " + fmt, self.address_string(), *args)

        def _cors(self) -> None:
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "*")

        def do_OPTIONS(self) -> None:  # noqa: N802
            self.send_response(204)
            self._cors()
            self.end_headers()

        def _json(self, code: int, obj: Any) -> None:
            body = json.dumps(obj).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self._cors()
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:  # noqa: N802
            parsed = urlparse(self.path)
            path = parsed.path.rstrip("/") or "/"
            if path == "/health":
                return self._json(200, health_dict(runtime))
            if path == "/cameras":
                return self._json(
                    200,
                    {
                        "cameras": [
                            {"id": p.id, "name": p.name, "district": p.district, "feedType": "simulated"}
                            for p in CCTV_PRESETS
                        ]
                    },
                )
            if path == "/detections":
                return self._json(200, runtime.snapshot())
            if path.startswith("/camera/"):
                runtime.session.set_camera(path.split("/camera/", 1)[1])
                return self._json(200, {"ok": True, "camera_id": runtime.session.camera_id})
            if path.startswith("/weather/"):
                name = path.split("/weather/", 1)[1]
                if name not in WEATHER_PRESETS:
                    return self._json(400, {"ok": False, "error": "unknown weather"})
                runtime.session.set_weather(name)
                return self._json(200, {"ok": True, "weather": runtime.session.weather_name})
            if path == "/stream" or path.startswith("/stream/"):
                if path.startswith("/stream/"):
                    runtime.session.set_camera(path.split("/stream/", 1)[1])
                self.send_response(200)
                self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
                self._cors()
                self.end_headers()
                try:
                    while True:
                        jpg = runtime.jpeg()
                        if jpg:
                            self.wfile.write(b"--frame\r\nContent-Type: image/jpeg\r\n\r\n" + jpg + b"\r\n")
                        time.sleep(0.04)
                except (BrokenPipeError, ConnectionResetError):
                    return
            self.send_response(404)
            self.end_headers()

        def do_POST(self) -> None:  # noqa: N802
            self.do_GET()

    httpd = ThreadingHTTPServer((bind, http_port), Handler)
    log.info("stdlib CARLA CCTV on http://%s:%s/stream", bind, http_port)
    httpd.serve_forever()


def main(argv: list[str] | None = None) -> None:
    logging.basicConfig(level=logging.INFO, format="[%(asctime)s] %(levelname)s %(message)s")
    p = argparse.ArgumentParser(description="SOMGOV CARLA CCTV bridge (Unreal RGB only)")
    p.add_argument("--mode", choices=["carla"], default="carla", help="CARLA only — no fake file scenes")
    p.add_argument("--host", default=os.getenv("CARLA_HOST", "127.0.0.1"))
    p.add_argument("--port", type=int, default=int(os.getenv("CARLA_PORT", "2000")))
    p.add_argument("--http-port", type=int, default=int(os.getenv("CCTV_HTTP_PORT", "5000")))
    p.add_argument("--bind", default="0.0.0.0")
    p.add_argument("--town", default=os.getenv("CARLA_TOWN", "Town10HD_Opt"))
    p.add_argument("--vehicles", type=int, default=60)
    p.add_argument("--width", type=int, default=1920)
    p.add_argument("--height", type=int, default=1080)
    p.add_argument("--fps", type=int, default=25)
    p.add_argument("--weather", default=os.getenv("CARLA_WEATHER", "sunny"), choices=list(WEATHER_PRESETS))
    p.add_argument("--retry-seconds", type=int, default=8, help="Retry CARLA connect while serving offline slate")
    args = p.parse_args(argv)

    session = CarlaCctvSession(
        host=args.host,
        port=args.port,
        town=args.town,
        width=args.width,
        height=args.height,
        fps=args.fps,
        vehicle_count=args.vehicles,
        weather=args.weather,
    )
    if not session.connect():
        log.error("%s", session.error)
        # Background reconnect so starting CarlaUE4 later recovers without restart
        def _reconnect():
            while not session.connected:
                time.sleep(args.retry_seconds)
                log.info("Retrying CARLA connect...")
                if session.connect():
                    break

        threading.Thread(target=_reconnect, daemon=True).start()

    detector = Detector()
    runtime = Runtime(session, detector)
    runtime.start()

    try:
        run_flask(runtime, args.bind, args.http_port)
    except Exception as exc:  # noqa: BLE001
        log.warning("Flask unavailable (%s) — using stdlib HTTP server", exc)
        run_stdlib(runtime, args.bind, args.http_port)


if __name__ == "__main__":
    main()
