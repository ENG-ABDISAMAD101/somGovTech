from __future__ import annotations

import time
from dataclasses import dataclass, field, asdict
from typing import Any


@dataclass
class PerfCounters:
    t0: float = field(default_factory=time.perf_counter)
    decode_s: float = 0.0
    infer_s: float = 0.0
    ocr_s: float = 0.0
    frames_total: int = 0
    frames_inferred: int = 0
    frames_ocr: int = 0
    ocr_crops: int = 0
    peak_rss_mb: float = 0.0
    sample_fps: float = 0.0
    video_fps: float = 0.0
    backend: str = "torch"
    model: str = "yolo11n.pt"
    imgsz: int = 512
    device: str = "cpu"

    def note_rss(self) -> None:
        try:
            import os

            import psutil

            rss = psutil.Process(os.getpid()).memory_info().rss / (1024 * 1024)
            if rss > self.peak_rss_mb:
                self.peak_rss_mb = round(rss, 1)
        except Exception:
            pass

    def elapsed(self) -> float:
        return time.perf_counter() - self.t0

    def snapshot(self) -> dict[str, Any]:
        elapsed = max(1e-6, self.elapsed())
        ai_fps = self.frames_inferred / elapsed
        return {
            **{k: v for k, v in asdict(self).items() if k != "t0"},
            "processing_seconds": round(elapsed, 2),
            "ai_frames_per_second": round(ai_fps, 3),
            "decode_share": round(self.decode_s / elapsed, 4),
            "infer_share": round(self.infer_s / elapsed, 4),
            "ocr_share": round(self.ocr_s / elapsed, 4),
        }
