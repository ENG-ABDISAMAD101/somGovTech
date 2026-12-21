from __future__ import annotations

import threading
from pathlib import Path
from typing import Any

_lock = threading.Lock()
_cache: dict[str, Any] = {}


def _normalize_model_name(name: str) -> str:
    model_name = str(name or "yolo11n.pt")
    if model_name in {"yolo11n", "yolov8n", "yolo11s", "yolov8s"}:
        model_name = f"{model_name}.pt"
    if not Path(model_name).suffix:
        model_name = f"{model_name}.pt"
    return model_name


def _cache_dir() -> Path:
    d = Path(__file__).resolve().parents[1] / ".model-cache"
    d.mkdir(parents=True, exist_ok=True)
    return d


def resolve_inference_backend(preference: str, device: str) -> str:
    pref = (preference or "auto").lower()
    if pref in {"torch", "onnx", "openvino"}:
        return pref
    if device == "cpu":
        try:
            import openvino  # noqa: F401

            return "openvino"
        except Exception:
            pass
        try:
            import onnxruntime  # noqa: F401

            return "onnx"
        except Exception:
            return "torch"
    return "torch"


def _export_once(pt_path: str, fmt: str) -> Path | None:
    from ultralytics import YOLO

    try:
        model = YOLO(pt_path)
        out = model.export(format=fmt, imgsz=512, half=False, simplify=True)
        path = Path(str(out))
        if not path.is_file() and path.is_dir():
            # OpenVINO export yields a directory
            return path
        if path.is_file():
            dest = _cache_dir() / path.name
            if path.resolve() != dest.resolve():
                dest.write_bytes(path.read_bytes())
                return dest
            return path
        return path if path.exists() else None
    except Exception as exc:  # noqa: BLE001
        print(f"export format={fmt} failed: {exc}", flush=True)
        return None


def get_yolo(
    model_name: str = "yolo11n.pt",
    *,
    device: str = "cpu",
    backend: str = "auto",
) -> tuple[Any, str, str]:
    """Load YOLO once per process. Returns (model, resolved_path, backend_used)."""
    from ultralytics import YOLO

    base = _normalize_model_name(model_name)
    if device == "cpu" and "yolo11l" in base:
        base = "yolo11n.pt"

    want = resolve_inference_backend(backend, device)
    cache_key = f"{base}|{device}|{want}"
    with _lock:
        hit = _cache.get(cache_key)
        if hit is not None:
            return hit["model"], hit["path"], hit["backend"]

        used = "torch"
        resolved = base
        model = YOLO(base)

        if want == "openvino" and device == "cpu":
            exported = _export_once(base, "openvino")
            if exported is not None:
                try:
                    model = YOLO(str(exported))
                    used = "openvino"
                    resolved = str(exported)
                except Exception as exc:  # noqa: BLE001
                    print(f"openvino load failed: {exc}", flush=True)
                    want = "onnx"

        if used == "torch" and want in {"onnx", "openvino"} and device == "cpu":
            exported = _export_once(base, "onnx")
            if exported is not None and exported.is_file():
                try:
                    model = YOLO(str(exported))
                    used = "onnx"
                    resolved = str(exported)
                except Exception as exc:  # noqa: BLE001
                    print(f"onnx load failed: {exc}", flush=True)
                    model = YOLO(base)
                    used = "torch"
                    resolved = base

        _cache[cache_key] = {"model": model, "path": resolved, "backend": used}
        print(f"yolo ready model={resolved} backend={used} device={device}", flush=True)
        return model, resolved, used
