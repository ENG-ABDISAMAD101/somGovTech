"""Kalman + forward-backward style smoothing for track boxes.

Preserves real scale changes; rejects implausible jumps.
Raw detections are kept separately for verification.
"""

from __future__ import annotations

from typing import Any


def _lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def interpolate_gaps(
    frames: list[dict[str, Any]],
    max_gap: int = 16,
) -> list[dict[str, Any]]:
    """Densify only within one sample stride (default ≤16 frames @ 30fps / sampleFps≈2).

    Do NOT fill missed samples or multi-second holes — those fabricate trajectories that
    the UI then paints on empty road or onto a later vehicle (bbox attach bug).
    """
    if len(frames) < 2:
        return frames
    by_f = {int(f["frame"]): f for f in frames}
    keys = sorted(by_f)
    out = []
    for i, f0 in enumerate(keys[:-1]):
        out.append(by_f[f0])
        f1 = keys[i + 1]
        gap = f1 - f0
        if 1 < gap <= max_gap:
            a = by_f[f0]["bbox"]
            b = by_f[f1]["bbox"]
            for g in range(1, gap):
                t = g / gap
                out.append(
                    {
                        "frame": f0 + g,
                        "time_s": _lerp(by_f[f0]["time_s"], by_f[f1]["time_s"], t),
                        "bbox": {
                            "x": _lerp(a["x"], b["x"], t),
                            "y": _lerp(a["y"], b["y"], t),
                            "w": _lerp(a["w"], b["w"], t),
                            "h": _lerp(a["h"], b["h"], t),
                        },
                        "confidence": min(by_f[f0].get("confidence", 0.5), by_f[f1].get("confidence", 0.5)),
                        "interpolated": True,
                    }
                )
    out.append(by_f[keys[-1]])
    return sorted(out, key=lambda r: r["frame"])


def split_track_segments(
    frames: list[dict[str, Any]],
    max_gap_s: float = 2.0,
) -> list[list[dict[str, Any]]]:
    """Split one ByteTrack ID into segments when observations are temporally discontinuous.

    Prevents a single track_id from spanning two different physical vehicles after a long hole.
    """
    if not frames:
        return []
    ordered = sorted(frames, key=lambda f: float(f.get("time_s") or 0.0))
    segments: list[list[dict[str, Any]]] = [[ordered[0]]]
    for fr in ordered[1:]:
        prev_t = float(segments[-1][-1].get("time_s") or 0.0)
        cur_t = float(fr.get("time_s") or 0.0)
        if cur_t - prev_t > max_gap_s:
            segments.append([fr])
        else:
            segments[-1].append(fr)
    return [seg for seg in segments if len(seg) >= 2]


def rts_smooth_track(
    frames: list[dict[str, Any]],
    process_q: float = 0.03,
    max_gap: int = 16,
) -> list[dict[str, Any]]:
    """Forward EMA + backward pass (lightweight RTS-like). Adaptive to motion."""
    if len(frames) < 3:
        return frames
    frames = interpolate_gaps(frames, max_gap=max_gap)
    n = len(frames)
    xs = [f["bbox"]["x"] + f["bbox"]["w"] / 2 for f in frames]
    ys = [f["bbox"]["y"] + f["bbox"]["h"] / 2 for f in frames]
    ws = [f["bbox"]["w"] for f in frames]
    hs = [f["bbox"]["h"] for f in frames]

    def fwd_bwd(series: list[float], alpha_base: float) -> list[float]:
        fwd = [series[0]]
        for i in range(1, n):
            jump = abs(series[i] - series[i - 1])
            # Less smoothing on large real motion; more on jitter
            alpha = min(0.85, max(0.2, alpha_base + jump * 2))
            fwd.append((1 - alpha) * fwd[-1] + alpha * series[i])
        bwd = [0.0] * n
        bwd[-1] = fwd[-1]
        for i in range(n - 2, -1, -1):
            jump = abs(fwd[i] - fwd[i + 1])
            alpha = min(0.85, max(0.2, alpha_base + jump * 2))
            bwd[i] = (1 - alpha) * bwd[i + 1] + alpha * fwd[i]
        return [(fwd[i] + bwd[i]) / 2 for i in range(n)]

    sxs = fwd_bwd(xs, 0.35)
    sys = fwd_bwd(ys, 0.35)
    # Size smoother — slower (preserve perspective growth)
    sws = fwd_bwd(ws, 0.22 + process_q)
    shs = fwd_bwd(hs, 0.22 + process_q)

    smoothed = []
    for i, fr in enumerate(frames):
        raw = fr["bbox"]
        w, h = max(0.01, sws[i]), max(0.01, shs[i])
        # YOLO/CCTV often over-extends into the road — clamp portrait boxes toward body.
        # Preserve the roof (top): shrink height downward from the smoothed center top.
        max_h = min(0.42, max(0.08, w * 1.18))
        top = sys[i] - hs[i] / 2  # prefer original series top before size shrink
        if h > max_h:
            h = max_h
        x = max(0.0, min(1.0 - w, sxs[i] - w / 2))
        y = max(0.0, min(1.0 - h, top))
        if y + h > 0.88:
            h = max(0.08, 0.88 - y)
        smoothed.append(
            {
                **fr,
                "bbox": {"x": x, "y": y, "w": w, "h": h},
                "bbox_raw": raw,
            }
        )
    return smoothed
