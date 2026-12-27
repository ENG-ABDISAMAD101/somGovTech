"""Generate a short recorded CCTV demo loop (not live CARLA)."""

from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np


def main() -> None:
    out = Path(r"d:\govtech\data\samples\cctv\mogadishu_demo.mp4")
    out.parent.mkdir(parents=True, exist_ok=True)
    w, h, fps, n = 1280, 720, 20, 200
    fourcc = cv2.VideoWriter_fourcc(*"mp4v")
    writer = cv2.VideoWriter(str(out), fourcc, fps, (w, h))
    rng = np.random.default_rng(7)
    cars = []
    for i in range(8):
        cars.append(
            {
                "x": float(rng.integers(80, w - 200)),
                "y": float(rng.integers(h // 2, h - 80)),
                "vx": float(rng.uniform(2.5, 6.0)),
                "color": tuple(int(c) for c in rng.integers(40, 220, 3)),
                "plate": f"SO-{1000 + i}",
                "w": int(rng.integers(90, 140)),
                "h": int(rng.integers(45, 70)),
            }
        )
    for _ in range(n):
        frame = np.zeros((h, w, 3), dtype=np.uint8)
        frame[:] = (48, 48, 52)
        cv2.rectangle(frame, (0, h // 2 - 20), (w, h), (36, 36, 40), -1)
        for lx in range(0, w, 90):
            cv2.rectangle(frame, (lx, h // 2 + 90), (lx + 40, h // 2 + 98), (200, 200, 200), -1)
        for bx in range(0, w, 160):
            bh = 120 + (bx * 37) % 180
            cv2.rectangle(frame, (bx, h // 2 - 20 - bh), (bx + 140, h // 2 - 20), (70, 75, 85), -1)
            cv2.rectangle(
                frame,
                (bx + 20, h // 2 - 20 - bh + 30),
                (bx + 50, h // 2 - 20 - bh + 60),
                (180, 200, 220),
                -1,
            )
        cv2.putText(
            frame,
            "KM4 CCTV  |  RECORDED DEMO",
            (24, 36),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.7,
            (220, 220, 220),
            2,
        )
        cv2.putText(
            frame,
            "RECORDED — not live CARLA",
            (24, 64),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.55,
            (120, 180, 255),
            1,
        )
        for c in cars:
            c["x"] = (c["x"] + c["vx"]) % (w + 160) - 80
            x, y = int(c["x"]), int(c["y"])
            cv2.rectangle(frame, (x, y), (x + c["w"], y + c["h"]), c["color"], -1)
            cv2.rectangle(
                frame,
                (x + 10, y + c["h"] - 18),
                (x + c["w"] - 10, y + c["h"] - 4),
                (240, 240, 240),
                -1,
            )
            cv2.putText(
                frame,
                c["plate"],
                (x + 14, y + c["h"] - 6),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.4,
                (20, 20, 20),
                1,
            )
        noise = rng.normal(0, 6, frame.shape).astype(np.int16)
        frame = np.clip(frame.astype(np.int16) + noise, 0, 255).astype(np.uint8)
        writer.write(frame)
    writer.release()
    print(f"wrote {out} ({out.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
