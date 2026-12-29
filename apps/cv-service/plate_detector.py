"""Learned licence-plate detector: custom YOLO11n exported to ONNX, CPU only.

Why this module exists
----------------------
It finds *where* plates are. It does not read them (OCR is separate) and it never looks up
registry or tax status. A detection is not a violation.

Model facts (verified from the file with ONNX Runtime; see models/plate/MANIFEST.json)
  input  : "images"  [1, 3, 640, 640] float32, RGB, 0..1, letterboxed with grey 114 padding
  output : "output0" [1, 5, 8400]      float32 = (cx, cy, w, h, class_score) in 640-letterbox pixels
There is NO separate objectness score: Ultralytics' single-class head already folds it into the one
class score (sigmoid applied at export). The 8400 anchors are 80x80 + 40x40 + 20x20 grids.

Honest limits
-------------
* Trained on Open Images V7 (mostly non-Somali plates). Held-out test: precision 0.913, recall 0.776,
  mAP50 0.829 (about 1 plate in 4-5 missed). Nothing here is evidence of Somali-plate accuracy.
* The default thresholds below are PROVISIONAL. They are not validated operating points.
* An empty result means "no plate found", never "vehicle unregistered".
"""

from __future__ import annotations

import hashlib
import os
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

INPUT_SIZE = 640
PAD_VALUE = 114

# PROVISIONAL, not validated operating thresholds (override with env vars).
DEFAULT_CONF = 0.25
DEFAULT_IOU = 0.45
DEFAULT_MAX_DET = 20
DEFAULT_CROP_PAD = 0.08
MIN_BOX_PX = 4.0


class PlateDetectorError(RuntimeError):
    """Base class. Callers must report it, never turn it into a simulated success."""


class PlateModelUnavailable(PlateDetectorError):
    """Model file missing/unreadable or onnxruntime not installed."""


class PlateInferenceError(PlateDetectorError):
    """The model loaded but running or decoding it failed."""


@dataclass(frozen=True)
class PlateBox:
    """One detected plate, in ORIGINAL image pixel coordinates (floats, clipped to the image)."""

    x1: float
    y1: float
    x2: float
    y2: float
    confidence: float

    @property
    def width(self) -> float:
        return self.x2 - self.x1

    @property
    def height(self) -> float:
        return self.y2 - self.y1

    def to_norm(self, img_w: int, img_h: int) -> dict[str, float]:
        """Normalised {x, y, w, h} in [0, 1], the shape the CV service already uses."""
        w, h = max(1.0, float(img_w)), max(1.0, float(img_h))
        return {"x": self.x1 / w, "y": self.y1 / h, "w": self.width / w, "h": self.height / h}


# --------------------------------------------------------------------------- config

def repo_root() -> Path:
    return Path(__file__).resolve().parents[2]


def default_model_path() -> Path:
    env = (os.getenv("PLATE_MODEL_PATH") or "").strip()
    return Path(env) if env else repo_root() / "models" / "plate" / "best.onnx"


def detector_mode() -> str:
    """'auto' (learned if the model file exists, otherwise an explicitly labelled heuristic),
    'learned' (learned only; failures are reported, never replaced) or 'heuristic' (legacy only)."""
    mode = (os.getenv("PLATE_DETECTOR") or "auto").strip().lower()
    return mode if mode in {"auto", "learned", "heuristic"} else "auto"


def heuristic_fallback_enabled() -> bool:
    """Run the legacy OpenCV heuristic when the learned detector found no plate. Off by default."""
    return (os.getenv("PLATE_HEURISTIC_FALLBACK") or "0").strip().lower() in {"1", "true", "yes"}


def _env_float(name: str, default: float, lo: float, hi: float) -> float:
    try:
        v = float(os.getenv(name, "").strip() or default)
    except ValueError:
        return default
    return min(hi, max(lo, v))


# --------------------------------------------------------------------------- pure functions

def to_bgr(image: Any) -> np.ndarray:
    """Validate and normalise an input image to uint8 HxWx3 BGR. Raises ValueError otherwise."""
    if not isinstance(image, np.ndarray) or image.size == 0:
        raise ValueError("image must be a non-empty numpy array")
    if image.dtype != np.uint8:
        raise ValueError(f"image must be uint8, got {image.dtype}")
    if image.ndim == 2:
        return np.repeat(image[:, :, None], 3, axis=2)
    if image.ndim == 3 and image.shape[2] == 3:
        return image
    if image.ndim == 3 and image.shape[2] == 4:
        return image[:, :, :3]
    raise ValueError(f"unsupported image shape {image.shape}")


def letterbox(bgr: np.ndarray, size: int = INPUT_SIZE) -> tuple[np.ndarray, float, float, float]:
    """Resize keeping aspect ratio, pad to size x size with grey, BGR->RGB, /255, NCHW float32.

    Returns (tensor, scale, pad_x, pad_y) where original = (letterboxed - pad) / scale."""
    import cv2

    h, w = bgr.shape[:2]
    scale = min(size / w, size / h)
    nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
    resized = cv2.resize(bgr, (nw, nh), interpolation=cv2.INTER_LINEAR) if (nw, nh) != (w, h) else bgr
    pad_x, pad_y = (size - nw) / 2.0, (size - nh) / 2.0
    left, top = int(round(pad_x - 0.1)), int(round(pad_y - 0.1))
    canvas = np.full((size, size, 3), PAD_VALUE, dtype=np.uint8)
    canvas[top:top + nh, left:left + nw] = resized
    rgb = canvas[:, :, ::-1]
    tensor = np.ascontiguousarray(rgb.transpose(2, 0, 1), dtype=np.float32)[None] / 255.0
    return tensor, scale, float(left), float(top)


def iou_one_to_many(box: np.ndarray, boxes: np.ndarray) -> np.ndarray:
    x1 = np.maximum(box[0], boxes[:, 0]); y1 = np.maximum(box[1], boxes[:, 1])
    x2 = np.minimum(box[2], boxes[:, 2]); y2 = np.minimum(box[3], boxes[:, 3])
    inter = np.clip(x2 - x1, 0, None) * np.clip(y2 - y1, 0, None)
    a = (box[2] - box[0]) * (box[3] - box[1])
    b = (boxes[:, 2] - boxes[:, 0]) * (boxes[:, 3] - boxes[:, 1])
    return inter / np.maximum(a + b - inter, 1e-9)


def nms(boxes: np.ndarray, scores: np.ndarray, iou_thr: float) -> list[int]:
    """Greedy NMS on xyxy boxes. Returns kept indices, highest score first."""
    order = np.argsort(-scores)
    keep: list[int] = []
    while order.size:
        i = int(order[0])
        keep.append(i)
        if order.size == 1:
            break
        rest = order[1:]
        order = rest[iou_one_to_many(boxes[i], boxes[rest]) <= iou_thr]
    return keep


def decode(output: np.ndarray, scale: float, pad_x: float, pad_y: float, img_w: int, img_h: int,
           conf: float = DEFAULT_CONF, iou: float = DEFAULT_IOU, max_det: int = DEFAULT_MAX_DET) -> list[PlateBox]:
    """Turn the raw [1, 5, N] tensor into boxes in original-image pixels.

    Row order is cx, cy, w, h, score (letterbox pixels). There is no objectness column."""
    out = np.asarray(output)
    if out.ndim != 3 or out.shape[0] != 1 or out.shape[1] != 5:
        raise PlateInferenceError(f"unexpected model output shape {tuple(out.shape)}; expected (1, 5, N)")
    p = out[0].T.astype(np.float32, copy=False)          # (N, 5)
    if not np.isfinite(p).all():
        raise PlateInferenceError("model output contains NaN/inf")
    p = p[p[:, 4] >= conf]
    if p.shape[0] == 0:
        return []
    cx, cy, w, h, s = p[:, 0], p[:, 1], p[:, 2], p[:, 3], p[:, 4]
    xyxy = np.stack([cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2], axis=1)
    xyxy[:, [0, 2]] = (xyxy[:, [0, 2]] - pad_x) / scale
    xyxy[:, [1, 3]] = (xyxy[:, [1, 3]] - pad_y) / scale
    xyxy[:, [0, 2]] = np.clip(xyxy[:, [0, 2]], 0, img_w)
    xyxy[:, [1, 3]] = np.clip(xyxy[:, [1, 3]], 0, img_h)
    ok = ((xyxy[:, 2] - xyxy[:, 0]) >= MIN_BOX_PX) & ((xyxy[:, 3] - xyxy[:, 1]) >= MIN_BOX_PX)
    xyxy, s = xyxy[ok], s[ok]
    if xyxy.shape[0] == 0:
        return []
    keep = nms(xyxy, s, iou)[:max_det]
    return [PlateBox(float(xyxy[i, 0]), float(xyxy[i, 1]), float(xyxy[i, 2]), float(xyxy[i, 3]), float(s[i])) for i in keep]


def crop_plate(image: np.ndarray, box: PlateBox, pad_frac: float = DEFAULT_CROP_PAD) -> np.ndarray | None:
    """Crop the plate with a small safe margin, clipped to the image. None if it ends up empty."""
    h, w = image.shape[:2]
    px, py = box.width * pad_frac, box.height * pad_frac
    x1, y1 = int(max(0, np.floor(box.x1 - px))), int(max(0, np.floor(box.y1 - py)))
    x2, y2 = int(min(w, np.ceil(box.x2 + px))), int(min(h, np.ceil(box.y2 + py)))
    if x2 - x1 < 2 or y2 - y1 < 2:
        return None
    return image[y1:y2, x1:x2]


# --------------------------------------------------------------------------- session

class PlateDetector:
    """Lazy, reusable ONNX Runtime CPU session. Thread-safe."""

    def __init__(self, model_path: str | Path | None = None, conf: float | None = None, iou: float | None = None,
                 max_det: int | None = None, threads: int | None = None) -> None:
        self.model_path = Path(model_path) if model_path else default_model_path()
        self.conf = conf if conf is not None else _env_float("PLATE_DET_CONF", DEFAULT_CONF, 0.01, 0.99)
        self.iou = iou if iou is not None else _env_float("PLATE_DET_IOU", DEFAULT_IOU, 0.05, 0.95)
        self.max_det = max_det if max_det is not None else int(_env_float("PLATE_DET_MAX", DEFAULT_MAX_DET, 1, 100))
        cpu = os.cpu_count() or 2
        self.threads = threads if threads is not None else int(_env_float("PLATE_ORT_THREADS", min(2, cpu), 1, max(1, cpu)))
        self._session: Any = None
        self._input_name = ""
        self._lock = threading.Lock()
        self.last_ms: float | None = None

    # -- lifecycle
    def _ensure(self) -> None:
        if self._session is not None:
            return
        with self._lock:
            if self._session is not None:
                return
            if not self.model_path.is_file():
                raise PlateModelUnavailable(f"plate model not found: {self.model_path}")
            try:
                import onnxruntime as ort
            except Exception as exc:
                raise PlateModelUnavailable(f"onnxruntime is not installed ({exc})") from exc
            try:
                opts = ort.SessionOptions()
                opts.intra_op_num_threads = self.threads
                opts.inter_op_num_threads = 1
                opts.enable_cpu_mem_arena = False          # keep RAM flat on small machines
                opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
                sess = ort.InferenceSession(str(self.model_path), sess_options=opts, providers=["CPUExecutionProvider"])
                inp, out = sess.get_inputs()[0], sess.get_outputs()[0]
                if list(inp.shape) != [1, 3, INPUT_SIZE, INPUT_SIZE] or list(out.shape) != [1, 5, 8400]:
                    raise ValueError(f"unexpected tensor shapes in={inp.shape} out={out.shape}")
            except Exception as exc:
                raise PlateModelUnavailable(f"could not load {self.model_path.name}: {exc}") from exc
            self._input_name = inp.name
            self._session = sess

    def available(self) -> tuple[bool, str | None]:
        try:
            self._ensure()
            return True, None
        except PlateDetectorError as exc:
            return False, str(exc)

    def info(self) -> dict[str, Any]:
        ok, err = self.available()
        return {
            "engine": "onnx-yolo11n-plate", "available": ok, "error": err, "model": str(self.model_path),
            "conf": self.conf, "iou": self.iou, "maxDet": self.max_det, "threads": self.threads,
            "thresholdsValidated": False,
        }

    def sha256(self) -> str | None:
        if not self.model_path.is_file():
            return None
        h = hashlib.sha256()
        with open(self.model_path, "rb") as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                h.update(chunk)
        return h.hexdigest()

    # -- inference
    def detect(self, image: Any) -> list[PlateBox]:
        """Detect plates. Raises ValueError (bad input), PlateModelUnavailable or PlateInferenceError.
        An empty list means inference succeeded and found no plate."""
        bgr = to_bgr(image)
        self._ensure()
        h, w = bgr.shape[:2]
        try:
            tensor, scale, pad_x, pad_y = letterbox(bgr)
            t0 = time.perf_counter()
            out = self._session.run(None, {self._input_name: tensor})[0]
            self.last_ms = (time.perf_counter() - t0) * 1000.0
        except Exception as exc:
            raise PlateInferenceError(f"inference failed: {type(exc).__name__}: {exc}") from exc
        return decode(out, scale, pad_x, pad_y, w, h, self.conf, self.iou, self.max_det)


_detector: PlateDetector | None = None
_detector_key: tuple[str, float, float] | None = None
_detector_lock = threading.Lock()


def get_detector() -> PlateDetector:
    """Process-wide detector (one session reused for every request). Re-created if the config changes."""
    global _detector, _detector_key
    key = (str(default_model_path()), _env_float("PLATE_DET_CONF", DEFAULT_CONF, 0.01, 0.99),
           _env_float("PLATE_DET_IOU", DEFAULT_IOU, 0.05, 0.95))
    with _detector_lock:
        if _detector is None or _detector_key != key:
            _detector, _detector_key = PlateDetector(), key
        return _detector


def model_present() -> bool:
    return default_model_path().is_file()
