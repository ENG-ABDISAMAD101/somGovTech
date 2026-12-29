"""Software tests for the learned plate detector and the simulated-fallback isolation.

Synthetic arrays only. No network, no database, no camera. Run from apps/cv-service:
    .venv/Scripts/python.exe -m unittest discover -s tests -v
"""
from __future__ import annotations

import importlib
import inspect
import json
import os
import sys
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import plate_detector as pdet  # noqa: E402

MODEL = pdet.repo_root() / "models" / "plate" / "best.onnx"


def make_output(boxes_letterbox, n=8400):
    """Fabricate a raw (1, 5, N) model output with the given (cx, cy, w, h, score) rows."""
    out = np.zeros((1, 5, n), dtype=np.float32)
    for i, (cx, cy, w, h, s) in enumerate(boxes_letterbox):
        out[0, :, i * 7] = (cx, cy, w, h, s)
    return out


def to_letterbox(box_xyxy, scale, pad_x, pad_y):
    x1, y1, x2, y2 = box_xyxy
    return ((x1 + x2) / 2 * scale + pad_x, (y1 + y2) / 2 * scale + pad_y, (x2 - x1) * scale, (y2 - y1) * scale)


class Preprocessing(unittest.TestCase):
    def test_letterbox_geometry_and_channels(self):
        img = np.zeros((720, 1280, 3), np.uint8)
        img[:] = (10, 20, 30)                                   # BGR
        t, scale, px, py = pdet.letterbox(img)
        self.assertEqual(t.shape, (1, 3, 640, 640))
        self.assertEqual(t.dtype, np.float32)
        self.assertAlmostEqual(scale, 0.5)
        self.assertEqual((px, py), (0.0, 140.0))
        self.assertAlmostEqual(float(t[0, 0, 320, 320]), 30 / 255, places=4)   # channel 0 is R (swapped from BGR)
        self.assertAlmostEqual(float(t[0, 2, 320, 320]), 10 / 255, places=4)
        self.assertAlmostEqual(float(t[0, 0, 0, 0]), 114 / 255, places=4)      # grey padding
        self.assertLessEqual(float(t.max()), 1.0)

    def test_portrait_and_square_inputs(self):
        for shape in ((1024, 768), (640, 640), (300, 900), (50, 50)):
            t, scale, px, py = pdet.letterbox(np.zeros((*shape, 3), np.uint8))
            self.assertEqual(t.shape, (1, 3, 640, 640))
            self.assertTrue(px >= 0 and py >= 0)

    def test_to_bgr_validation(self):
        for bad in (None, "x", np.zeros((0, 0, 3), np.uint8), np.zeros((4, 4, 3), np.float32), np.zeros(5, np.uint8),
                    np.zeros((4, 4, 2), np.uint8)):
            with self.assertRaises(ValueError):
                pdet.to_bgr(bad)
        self.assertEqual(pdet.to_bgr(np.zeros((4, 4), np.uint8)).shape, (4, 4, 3))
        self.assertEqual(pdet.to_bgr(np.zeros((4, 4, 4), np.uint8)).shape, (4, 4, 3))


class Decoding(unittest.TestCase):
    W, H = 1280, 720

    def setUp(self):
        _, self.scale, self.px, self.py = pdet.letterbox(np.zeros((self.H, self.W, 3), np.uint8))

    def test_coordinate_restoration(self):
        truth = (400.0, 300.0, 560.0, 350.0)
        out = make_output([(*to_letterbox(truth, self.scale, self.px, self.py), 0.9)])
        boxes = pdet.decode(out, self.scale, self.px, self.py, self.W, self.H)
        self.assertEqual(len(boxes), 1)
        b = boxes[0]
        for got, want in zip((b.x1, b.y1, b.x2, b.y2), truth):
            self.assertAlmostEqual(got, want, places=2)
        self.assertAlmostEqual(b.confidence, 0.9, places=5)

    def test_no_objectness_column_assumed(self):
        # Row 4 is the score. A tensor with only 5 rows must decode; a 6-row (objectness) tensor must be refused.
        with self.assertRaises(pdet.PlateInferenceError):
            pdet.decode(np.zeros((1, 6, 8400), np.float32), 1, 0, 0, 640, 640)

    def test_multiple_detections_and_nms(self):
        a = (100.0, 100.0, 220.0, 150.0)
        a_dup = (104.0, 102.0, 224.0, 152.0)            # IoU with a is high -> suppressed
        b = (700.0, 400.0, 820.0, 450.0)                # far away -> kept
        rows = [(*to_letterbox(a, self.scale, self.px, self.py), 0.80),
                (*to_letterbox(a_dup, self.scale, self.px, self.py), 0.60),
                (*to_letterbox(b, self.scale, self.px, self.py), 0.55)]
        boxes = pdet.decode(make_output(rows), self.scale, self.px, self.py, self.W, self.H)
        self.assertEqual(len(boxes), 2)
        self.assertEqual([round(x.confidence, 2) for x in boxes], [0.80, 0.55])    # highest score first
        self.assertAlmostEqual(boxes[0].x1, a[0], places=1)

    def test_threshold_and_empty(self):
        rows = [(*to_letterbox((10, 10, 100, 40), self.scale, self.px, self.py), 0.10)]
        self.assertEqual(pdet.decode(make_output(rows), self.scale, self.px, self.py, self.W, self.H, conf=0.25), [])
        self.assertEqual(pdet.decode(np.zeros((1, 5, 8400), np.float32), self.scale, self.px, self.py, self.W, self.H), [])
        self.assertEqual(len(pdet.decode(make_output(rows), self.scale, self.px, self.py, self.W, self.H, conf=0.05)), 1)

    def test_clipping_and_degenerate_boxes(self):
        spill = (1200.0, 650.0, 1400.0, 800.0)          # runs past the right/bottom edge
        tiny = (50.0, 50.0, 52.0, 51.0)                 # smaller than MIN_BOX_PX
        rows = [(*to_letterbox(spill, self.scale, self.px, self.py), 0.9), (*to_letterbox(tiny, self.scale, self.px, self.py), 0.9)]
        boxes = pdet.decode(make_output(rows), self.scale, self.px, self.py, self.W, self.H)
        self.assertEqual(len(boxes), 1)
        self.assertLessEqual(boxes[0].x2, self.W)
        self.assertLessEqual(boxes[0].y2, self.H)
        self.assertGreaterEqual(boxes[0].x1, 0)

    def test_bad_outputs(self):
        for bad in (np.zeros((1, 8400, 5), np.float32), np.zeros((5, 8400), np.float32), np.zeros((2, 5, 8400), np.float32)):
            with self.assertRaises(pdet.PlateInferenceError):
                pdet.decode(bad, 1, 0, 0, 640, 640)
        nan = np.zeros((1, 5, 8400), np.float32); nan[0, 4, 3] = np.nan
        with self.assertRaises(pdet.PlateInferenceError):
            pdet.decode(nan, 1, 0, 0, 640, 640)

    def test_max_det(self):
        rows = [(50 + 60 * i, 50.0, 40.0, 20.0, 0.9 - 0.01 * i) for i in range(10)]
        self.assertEqual(len(pdet.decode(make_output(rows), 1.0, 0, 0, 640, 640, max_det=3)), 3)

    def test_crop_plate(self):
        img = np.arange(100 * 200 * 3, dtype=np.uint8).reshape(100, 200, 3)
        crop = pdet.crop_plate(img, pdet.PlateBox(50, 40, 90, 60, 0.9))
        self.assertEqual(crop.shape[:2], (24, 48))      # 20x40 box + 8% padding each side (1.6 px, 3.2 px), rounded outward
        edge = pdet.crop_plate(img, pdet.PlateBox(-5, -5, 20, 10, 0.9))
        self.assertGreaterEqual(edge.shape[0], 2)
        self.assertIsNone(pdet.crop_plate(img, pdet.PlateBox(300, 10, 340, 30, 0.9)))   # entirely outside the image

    def test_norm_bbox(self):
        d = pdet.PlateBox(100, 50, 300, 150, 0.9).to_norm(1000, 500)
        self.assertEqual(d, {"x": 0.1, "y": 0.1, "w": 0.2, "h": 0.2})


class FailureHandling(unittest.TestCase):
    IMG = np.zeros((120, 160, 3), np.uint8)

    def test_missing_model(self):
        det = pdet.PlateDetector("does-not-exist.onnx")
        with self.assertRaises(pdet.PlateModelUnavailable):
            det.detect(self.IMG)
        ok, err = det.available()
        self.assertFalse(ok)
        self.assertIn("not found", err)

    def test_invalid_input_is_not_a_model_error(self):
        det = pdet.PlateDetector("does-not-exist.onnx")
        for bad in (None, np.zeros((0, 3, 3), np.uint8), np.zeros((5, 5, 3), np.float64)):
            with self.assertRaises(ValueError):
                det.detect(bad)

    def test_inference_failure(self):
        det = pdet.PlateDetector(MODEL if MODEL.is_file() else "x.onnx")

        class Boom:
            def run(self, *a, **k):
                raise RuntimeError("kaboom")

        det._session, det._input_name = Boom(), "images"
        with self.assertRaises(pdet.PlateInferenceError):
            det.detect(self.IMG)

    def test_env_thresholds_clamped(self):
        with mock.patch.dict(os.environ, {"PLATE_DET_CONF": "abc", "PLATE_DET_IOU": "9"}):
            det = pdet.PlateDetector("x.onnx")
        self.assertEqual(det.conf, pdet.DEFAULT_CONF)
        self.assertLessEqual(det.iou, 0.95)

    def test_mode_parsing(self):
        for raw, want in (("", "auto"), ("LEARNED", "learned"), ("heuristic", "heuristic"), ("junk", "auto")):
            with mock.patch.dict(os.environ, {"PLATE_DETECTOR": raw}):
                self.assertEqual(pdet.detector_mode(), want)


@unittest.skipUnless(MODEL.is_file(), "models/plate/best.onnx not present")
class RealModel(unittest.TestCase):
    def test_load_shapes_and_blank_inference(self):
        det = pdet.PlateDetector(MODEL)
        self.assertTrue(det.available()[0])
        self.assertEqual(det.sha256(), "c90252707a0bd962ece72634b6abce601bb7060e41f61882ed063aa5da8831bf")
        blank = np.full((480, 640, 3), 127, np.uint8)
        self.assertEqual(det.detect(blank), [])          # nothing to find: empty, not an error
        self.assertEqual(det.detect(blank), [])
        self.assertIsNotNone(det.last_ms)

    def test_session_reused(self):
        det = pdet.PlateDetector(MODEL)
        det.detect(np.zeros((64, 64, 3), np.uint8))
        first = det._session
        det.detect(np.zeros((64, 64, 3), np.uint8))
        self.assertIs(det._session, first)

    def test_thread_safety_smoke(self):
        det = pdet.PlateDetector(MODEL)
        errs = []

        def run():
            try:
                det.detect(np.full((200, 300, 3), 90, np.uint8))
            except Exception as exc:     # noqa: BLE001
                errs.append(exc)

        ts = [threading.Thread(target=run) for _ in range(4)]
        [t.start() for t in ts]; [t.join() for t in ts]
        self.assertEqual(errs, [])


class PlateVisionIntegration(unittest.TestCase):
    """The learned pass must report failures explicitly and never fall back silently."""

    def setUp(self):
        import plate_vision
        self.pv = plate_vision
        self.img = np.full((240, 320, 3), 100, np.uint8)
        pdet._detector = None

    def tearDown(self):
        pdet._detector = None

    def _boom_heuristics(self):
        return mock.patch.object(self.pv, "_opencv_plate_rois", side_effect=AssertionError("heuristic ran"))

    def test_learned_mode_missing_model_no_silent_fallback(self):
        with mock.patch.dict(os.environ, {"PLATE_DETECTOR": "learned", "PLATE_MODEL_PATH": "missing.onnx"}), self._boom_heuristics():
            dets, dbg = self.pv.read_plates_multi(self.img)
        self.assertEqual(dets, [])
        self.assertEqual(dbg["plateDetector"]["status"], "model_unavailable")
        self.assertEqual(dbg["detector"], "learned-onnx")

    def test_inference_error_reported_not_replaced(self):
        class Boom:
            def run(self, *a, **k):
                raise RuntimeError("x")
        det = pdet.PlateDetector(MODEL if MODEL.is_file() else "x.onnx")
        det._session, det._input_name = Boom(), "images"
        with mock.patch.dict(os.environ, {"PLATE_DETECTOR": "auto"}), mock.patch.object(pdet, "get_detector", return_value=det), \
                self._boom_heuristics():
            dets, dbg = self.pv.read_plates_multi(self.img)
        self.assertEqual(dets, [])
        self.assertEqual(dbg["plateDetector"]["status"], "inference_error")

    def test_auto_mode_missing_model_is_labelled_heuristic(self):
        with mock.patch.dict(os.environ, {"PLATE_DETECTOR": "auto", "PLATE_MODEL_PATH": "missing.onnx"}):
            dets, dbg = self.pv.read_plates_multi(self.img)
        self.assertEqual(dbg["plateDetector"]["status"], "model_unavailable")
        self.assertEqual(dbg["plateDetector"]["used"], "heuristic")
        self.assertEqual(dbg["detector"], "heuristic")
        self.assertTrue(all(d.detector == "heuristic" and d.detection_confidence is None for d in dets))

    @unittest.skipUnless(MODEL.is_file(), "model not present")
    def test_no_plate_is_empty_and_not_a_registry_claim(self):
        with mock.patch.dict(os.environ, {"PLATE_DETECTOR": "learned", "PLATE_MODEL_PATH": str(MODEL)}), self._boom_heuristics():
            dets, dbg = self.pv.read_plates_multi(self.img)
        self.assertEqual(dets, [])
        self.assertEqual(dbg["plateDetector"]["status"], "no_plate")
        self.assertFalse(dbg["plateDetector"]["thresholdsValidated"])

    def test_invalid_image_status(self):
        info = self.pv._learned_plate_pass(np.zeros((0, 0, 3), np.uint8))[1]
        self.assertEqual(info["status"], "invalid_input")

    def test_heuristic_mode_is_explicit(self):
        with mock.patch.dict(os.environ, {"PLATE_DETECTOR": "heuristic"}):
            dets, dbg = self.pv.read_plates_multi(self.img)
        self.assertEqual(dbg["plateDetector"]["status"], "disabled")
        self.assertEqual(dbg["detector"], "heuristic")


class SimulatedIsolation(unittest.TestCase):
    def _load_main(self, allow):
        env = {"CV_ALLOW_SIMULATED": "1" if allow else "0"}
        with mock.patch.dict(os.environ, env):
            import main
            return importlib.reload(main)

    def test_try_vision_never_invents_a_plate(self):
        main = self._load_main(False)
        src = inspect.getsource(main.try_vision)
        self.assertNotIn("MGD-4821", src)
        self.assertNotIn('source="simulated"', src)

    def test_simulated_endpoints_disabled_by_default(self):
        from fastapi.testclient import TestClient
        client = TestClient(self._load_main(False).app)
        self.assertEqual(client.get("/detect/sample").status_code, 409)
        self.assertEqual(client.post("/detect", json={"source": "live"}).status_code, 409)
        self.assertEqual(client.post("/ingest", json={"source": "live", "plateHint": "ZZ9999"}).status_code, 409)
        health = client.get("/health").json()
        self.assertFalse(health["simulatedAllowed"])
        self.assertFalse(health["plateDetector"]["thresholdsValidated"])

    def test_opt_in_is_always_labelled_simulated_and_never_ingested(self):
        from fastapi.testclient import TestClient
        main = self._load_main(True)
        client = TestClient(main.app)
        r = client.post("/detect", json={"source": "live", "plateHint": "ZZ9999"})
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertEqual(body["source"], "simulated")          # even though the caller claimed "live"
        self.assertIn("SIMULATED", body["note"])
        with mock.patch("httpx.AsyncClient.post", side_effect=AssertionError("network used")):
            self.assertEqual(client.post("/ingest", json={}).status_code, 409)   # still refused when opted in
        self._load_main(False)

    def test_stdlib_server_isolation(self):
        import stdlib_server as ss
        self.assertEqual(ss.sample("live")["source"], "simulated")
        server = ThreadingHTTPServer(("127.0.0.1", 0), ss.Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_address[1]}"
        try:
            def call(path, method="GET", data=None):
                req = urllib.request.Request(base + path, data=data, method=method, headers={"Content-Type": "application/json"})
                try:
                    with urllib.request.urlopen(req, timeout=10) as resp:
                        return resp.status, json.loads(resp.read())
                except urllib.error.HTTPError as exc:
                    return exc.code, json.loads(exc.read())
            with mock.patch.object(ss, "ALLOW_SIMULATED", False):
                self.assertEqual(call("/detect/sample")[0], 409)
                self.assertEqual(call("/detect", "POST", b"{}")[0], 409)
                self.assertEqual(call("/ingest", "POST", b'{"plateHint":"ZZ9999"}')[0], 409)
                code, health = call("/health")
                self.assertEqual(code, 200)
                self.assertFalse(health["simulatedAllowed"])
            with mock.patch.object(ss, "ALLOW_SIMULATED", True):
                code, body = call("/detect", "POST", b'{"source":"live"}')
                self.assertEqual((code, body["source"]), (200, "simulated"))
                self.assertEqual(call("/ingest", "POST", b"{}")[0], 409)
        finally:
            server.shutdown()


if __name__ == "__main__":
    unittest.main()
