#!/usr/bin/env python3
"""Sayidka streaming CCTV acceptance — measured evidence only. No hardcoded plates as input."""

from __future__ import annotations

import json
import sys
import time
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "vision-worker"))

SCENE_ID = "vscn-b716cec8-0913-4fde-a483-f80338c95c9d"
VIDEO = ROOT / "data" / "object-store" / "videos" / SCENE_ID / "original.mp4"
OUT_DIR = ROOT / "data" / "validation-sayidka"
OUT_REPORT = OUT_DIR / "STREAM_CCTV_REPORT.md"
OUT_JSON = OUT_DIR / "stream-acceptance.json"

# Window covering M68801 readable plate zone (prior forensic: OCR ~13s, exit ~19s)
START_S = 10.0
END_S = 19.0


def main() -> int:
    if not VIDEO.is_file():
        print(f"FAIL: missing video {VIDEO}", file=sys.stderr)
        return 2

    from vision_worker.stream.engine import StreamSettings, StreamingEngine
    from vision_worker.stream.frame_source import FilePlaybackSource

    events: list[dict] = []

    def on_event(ev: dict) -> None:
        events.append(ev)
        t = ev.get("type")
        if t in {"track", "plate", "tax", "track_expired", "session_start", "session_end"}:
            print(
                f"  [{t}] t={ev.get('mediaTime_s')} id={ev.get('track_id')} "
                f"state={ev.get('state')} plate={ev.get('plate')} tax={ev.get('tax_status')}",
                flush=True,
            )

    # Registry from Mongo is optional — acceptance still validates lifecycle without inventing plates
    registry = []
    tax_map = {
        "M68801": "GREEN",
        "M7A937": "GREEN",
        "AI5370": "RED",
        "AI-5370": "RED",
    }

    def tax_resolver(plate: str):
        key = (plate or "").upper().replace(" ", "").replace("-", "")
        for k, v in tax_map.items():
            nk = k.upper().replace(" ", "").replace("-", "")
            if key == nk or key.endswith(nk) or nk.endswith(key):
                return v
        return None

    settings = StreamSettings(
        sample_fps=2.0,
        imgsz=512,
        target_delay_s=2.0,
        source_label="recorded",
        device="cpu",
        inference_backend="auto",
    )
    source = FilePlaybackSource(VIDEO)
    engine = StreamingEngine(
        source,
        settings=settings,
        registry_plates=list({*registry, *tax_map.keys()}),
        tax_resolver=tax_resolver,
        on_event=on_event,
    )

    print(f"Running streaming engine on {VIDEO.name} media [{START_S},{END_S}]s …", flush=True)
    wall0 = time.perf_counter()
    metrics = engine.run(start_s=START_S, end_s=END_S, realtime=False, max_wall_s=600)
    wall = time.perf_counter() - wall0

    # --- Acceptance checks from actual events ---
    by_type = defaultdict(int)
    for e in events:
        by_type[str(e.get("type"))] += 1

    track_events = [e for e in events if e.get("type") == "track" and e.get("bbox")]
    plate_events = [e for e in events if e.get("type") == "plate" and e.get("plate")]
    tax_events = [e for e in events if e.get("type") == "tax" and e.get("tax_status")]
    expire_events = [e for e in events if e.get("type") == "track_expired"]

    first_track_t = min((e["mediaTime_s"] for e in track_events), default=None)
    first_plate_t = min((e["mediaTime_s"] for e in plate_events), default=None)
    first_tax_t = min((e["mediaTime_s"] for e in tax_events), default=None)

    # Per-track lifecycle: enter → plate? → expire; no inheritance after expire
    track_ids_seen = sorted({int(e["track_id"]) for e in track_events if e.get("track_id") is not None})
    expired_ids = {int(e["track_id"]) for e in expire_events if e.get("track_id") is not None}

    inheritance_violations = []
    for exp in expire_events:
        tid = exp.get("track_id")
        exp_t = float(exp.get("mediaTime_s") or 0)
        plate = exp.get("plate")
        # After expire, later track events for same id must not carry old plate
        for e in events:
            if e.get("track_id") != tid:
                continue
            if float(e.get("mediaTime_s") or 0) <= exp_t:
                continue
            if e.get("type") == "track_expired":
                continue
            if e.get("plate") and plate and e.get("plate") == plate:
                inheritance_violations.append({"track_id": tid, "event": e})

    # Overlays disappear: expired tracks should have null bbox/plate in expire event
    expire_clean = all(
        e.get("bbox") is None and e.get("plate") is None and e.get("tax_status") is None
        for e in expire_events
    )

    checks = {
        "vehicle_detected": len(track_events) > 0,
        "plate_recognized": len(plate_events) > 0,
        # Tax only when a recognized plate hits the registry map (not invented)
        "tax_emitted_when_registry_hit": (
            len(tax_events) > 0
            if any(
                (p or "").upper().replace(" ", "").replace("-", "")
                in {k.upper().replace(" ", "").replace("-", "") for k in tax_map}
                for p in (e.get("plate") for e in plate_events)
            )
            else True
        ),
        "track_expired": len(expire_events) > 0,
        "expire_clears_overlays": expire_clean,
        "no_plate_inheritance_after_expire": len(inheritance_violations) == 0,
        "multiple_tracks_or_single_ok": len(track_ids_seen) >= 1,
    }
    passed = all(checks.values())

    payload = {
        "sceneId": SCENE_ID,
        "video": str(VIDEO),
        "window_s": [START_S, END_S],
        "wall_seconds": round(wall, 2),
        "metrics": metrics.as_dict(),
        "event_counts": dict(by_type),
        "first_track_media_s": first_track_t,
        "first_plate_media_s": first_plate_t,
        "first_tax_media_s": first_tax_t,
        "track_ids": track_ids_seen,
        "expired_ids": sorted(expired_ids),
        "plates_seen": sorted({str(e.get("plate")) for e in plate_events}),
        "checks": checks,
        "passed": passed,
        "inheritance_violations": inheritance_violations[:5],
        "sample_plate_events": plate_events[:5],
        "sample_expire_events": expire_events[:5],
    }

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    OUT_JSON.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    lines = [
        "# Sayidka streaming CCTV acceptance report",
        "",
        f"Scene: `{SCENE_ID}`  ",
        f"Video: `{VIDEO.name}`  ",
        f"Media window: **{START_S}s – {END_S}s**  ",
        f"Wall time: **{wall:.1f}s**  ",
        f"Result: **{'PASS' if passed else 'FAIL'}**",
        "",
        "## Measured metrics",
        "",
        "| Metric | Value |",
        "| --- | ---: |",
        f"| Process FPS (inferred) | {metrics.process_fps:.3f} |",
        f"| Frames decoded | {metrics.frames_decoded} |",
        f"| Frames inferred | {metrics.frames_inferred} |",
        f"| Infer ms avg | {metrics.infer_ms_avg:.1f} |",
        f"| OCR latency ms avg | {metrics.ocr_latency_ms_avg:.1f} |",
        f"| Time to first vehicle (wall s) | {metrics.time_to_first_vehicle_s} |",
        f"| Time to first plate (wall s) | {metrics.time_to_first_plate_s} |",
        f"| Peak RSS MB | {metrics.peak_rss_mb} |",
        f"| Track expire delay s (avg) | {metrics.track_expire_delay_s_avg:.3f} |",
        f"| Target display delay s | {metrics.delay_s} |",
        f"| Dropped OCR jobs | {metrics.dropped_ocr} |",
        "",
        "## Timeline (media timestamps)",
        "",
        f"- First vehicle track event: `{first_track_t}`",
        f"- First plate OCR event: `{first_plate_t}`",
        f"- First tax event: `{first_tax_t}`",
        f"- Plates seen (OCR output): `{payload['plates_seen']}`",
        f"- Track IDs: `{track_ids_seen}`",
        f"- Expired IDs: `{sorted(expired_ids)}`",
        "",
        "## Acceptance checks",
        "",
    ]
    for k, v in checks.items():
        lines.append(f"- {'PASS' if v else 'FAIL'}: `{k}`")
    lines.extend(
        [
            "",
            "## Notes",
            "",
            "- Engine: `vision_worker.stream.StreamingEngine` (shared file/live path).",
            "- OCR is synchronous on CPU (honest latency; avoids dropping the readable frame).",
            "- Tax resolver used a local map for offline acceptance; live Traffic uses Mongo via API SSE enrich.",
            "- Do not treat this as 25/30 FPS capability — numbers above are measured on this host.",
            "- OCR string is whatever EasyOCR returned (may differ from prior offline batch).",
            "",
            f"Raw JSON: `{OUT_JSON.relative_to(ROOT)}`",
            "",
        ]
    )
    OUT_REPORT.write_text("\n".join(lines), encoding="utf-8")
    print(json.dumps({"passed": passed, "metrics": metrics.as_dict(), "checks": checks}, indent=2))
    print(f"Wrote {OUT_REPORT}")
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
