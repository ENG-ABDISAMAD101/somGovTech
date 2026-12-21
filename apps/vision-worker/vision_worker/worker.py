from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import time
from pathlib import Path

import cv2
import requests

from .detect import VideoRejected, analyze_video
from .preview import generate_preview_mp4

API = os.environ.get("SOMGOV_API_URL", "http://localhost:4000").rstrip("/")
TOKEN = os.environ.get("CV_INGEST_TOKEN") or os.environ.get("VISION_WORKER_TOKEN") or "dev-cv-ingest-token"
STORE = Path(os.environ.get("VISION_OBJECT_STORE") or Path(__file__).resolve().parents[3] / "data" / "object-store")
POLL_SEC = float(os.environ.get("VISION_POLL_SEC", "3"))
WORKER_ID = os.environ.get("VISION_WORKER_ID", f"cpu-{os.getpid()}")


def headers() -> dict[str, str]:
    return {"x-cv-token": TOKEN, "x-worker-id": WORKER_ID, "content-type": "application/json"}


def claim():
    r = requests.post(f"{API}/vision/worker/claim", headers=headers(), timeout=60)
    r.raise_for_status()
    return r.json()


def progress(job_id: str, pct: float, message: str, cursor=None, device: str | None = None):
    body = {"progress": pct, "message": message}
    if cursor:
        body["cursor"] = cursor
    if device:
        body["processingDevice"] = device
    # Progress is best-effort — never abort a long CPU analyze on a slow API reply.
    try:
        requests.post(
            f"{API}/vision/worker/jobs/{job_id}/progress",
            headers=headers(),
            json=body,
            timeout=120,
        ).raise_for_status()
    except Exception as exc:  # noqa: BLE001
        print(f"progress update skipped: {exc}", file=sys.stderr, flush=True)


_last_report: dict = {"at": 0.0, "thread": None}


def report_progress(job_id: str, pct: float, message: str, cursor=None, device: str | None = None) -> None:
    """Progress from inside the detection loop: at most every 5 s and never waited on."""
    previous = _last_report["thread"]
    if time.monotonic() - _last_report["at"] < 5 or (previous and previous.is_alive()):
        return
    thread = threading.Thread(target=progress, args=(job_id, pct, message, cursor, device), daemon=True)
    _last_report.update(at=time.monotonic(), thread=thread)
    thread.start()


def complete(job_id: str, body: dict):
    requests.post(f"{API}/vision/worker/jobs/{job_id}/complete", headers=headers(), json=body, timeout=180).raise_for_status()


def fail(job_id: str, error: str, retry: bool = True):
    requests.post(
        f"{API}/vision/worker/jobs/{job_id}/fail",
        headers=headers(),
        json={"error": error[:1900], "retry": retry},
        timeout=60,
    ).raise_for_status()


def resolve_local_key(key: str) -> Path | None:
    p = STORE / key
    return p if p.is_file() else None


def download_original(scene: dict, dest: Path) -> Path:
    key = scene.get("originalVideoKey")
    scene_id = scene.get("id") or scene.get("_id")
    if not key:
        raise RuntimeError("Scene missing originalVideoKey")
    local = resolve_local_key(key)
    if local and local.stat().st_size > 1024:
        print(f"using cached original {local} bytes={local.stat().st_size}", flush=True)
        return local
    if not scene_id:
        raise RuntimeError("Scene id required to download media from API")
    dest.parent.mkdir(parents=True, exist_ok=True)
    print(f"downloading original scene={scene_id} -> {dest}", flush=True)
    with requests.get(
        f"{API}/vision/scenes/{scene_id}/media",
        params={"which": "original"},
        headers={"x-cv-token": TOKEN, "x-worker-id": WORKER_ID},
        stream=True,
        timeout=600,
    ) as r:
        r.raise_for_status()
        with open(dest, "wb") as f:
            for chunk in r.iter_content(chunk_size=1024 * 1024):
                if chunk:
                    f.write(chunk)
    if dest.stat().st_size < 1024:
        raise RuntimeError(f"Downloaded video too small: {dest}")
    # Persist into object-store cache so resume / re-analyze skips S3
    cache = STORE / key
    try:
        cache.parent.mkdir(parents=True, exist_ok=True)
        if not cache.is_file() or cache.stat().st_size != dest.stat().st_size:
            cache.write_bytes(dest.read_bytes())
            print(f"cached original {cache} bytes={cache.stat().st_size}", flush=True)
        return cache
    except Exception as exc:  # noqa: BLE001
        print(f"cache write skipped: {exc}", flush=True)
        return dest


def _put_object(key: str, data: bytes, content_type: str) -> None:
    local_path = STORE / key
    local_path.parent.mkdir(parents=True, exist_ok=True)
    local_path.write_bytes(data)
    try:
        r = requests.put(
            f"{API}/vision/worker/objects",
            params={"key": key},
            headers={
                "x-cv-token": TOKEN,
                "x-worker-id": WORKER_ID,
                "content-type": "application/octet-stream",
                "x-somgov-content-type": content_type,
            },
            data=data,
            timeout=300,
        )
        if r.status_code >= 400:
            raise RuntimeError(f"API object put {key} -> {r.status_code} {r.text[:300]}")
        print(f"uploaded {key} bytes={len(data)}", flush=True)
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(f"Failed to persist {key}: {exc}") from exc


def write_outputs(scene_id: str, result: dict, preview_path: Path | None = None) -> dict[str, str | None]:
    tracks_key = f"videos/{scene_id}/tracks.json"
    report_key = f"videos/{scene_id}/report.json"
    thumb_key: str | None = f"videos/{scene_id}/thumbnail.jpg"
    preview_key = f"videos/{scene_id}/preview.mp4"

    _put_object(tracks_key, json.dumps(result["tracks"], separators=(",", ":")).encode("utf-8"), "application/json")
    report = {
        "stats": result["stats"],
        "models": result["tracks"].get("models"),
        "source": "recorded",
        "establishes_violation": False,
    }
    _put_object(report_key, json.dumps(report, indent=2).encode("utf-8"), "application/json")

    thumb = result.get("thumbnail_bgr")
    ok, enc = cv2.imencode(".jpg", thumb) if thumb is not None else (False, None)
    if ok:
        _put_object(thumb_key, enc.tobytes(), "image/jpeg")
    else:
        thumb_key = None

    preview_out: str | None = None
    if preview_path and preview_path.is_file():
        _put_object(preview_key, preview_path.read_bytes(), "video/mp4")
        preview_out = preview_key

    return {"tracksKey": tracks_key, "reportKey": report_key, "thumbnailKey": thumb_key, "previewVideoKey": preview_out}


def process_job(payload: dict) -> None:
    job = payload.get("job") or {}
    scene = payload.get("scene") or {}
    job_id = job.get("id") or job.get("_id")
    scene_id = scene.get("id") or scene.get("_id") or job.get("sceneId")
    if not job_id or not scene_id:
        return

    settings = dict(scene.get("analysisSettings") or {})
    # CPU defaults; a scene's own settings win.
    settings.setdefault("sampleFps", float(os.environ.get("VISION_SAMPLE_FPS", "8")))
    settings.setdefault("imgsz", int(os.environ.get("VISION_IMGSZ", "768")))
    settings.setdefault("inferenceBackend", os.environ.get("VISION_INFERENCE_BACKEND", "auto"))
    settings.setdefault("vehicleModel", os.environ.get("VISION_VEHICLE_MODEL", "yolo11n"))
    settings.setdefault("maxDurationSec", float(os.environ.get("VISION_MAX_DURATION_SEC", "1800")))
    settings.setdefault("device", "cpu")
    # The model has no rickshaw class; its "truck" hits on these streets are mostly Bajaj.
    if (settings.get("classMap") or {}).get("truck") == "bajaj":
        settings["classMap"] = {}  # the old default, stored on earlier scenes: it mislabelled real trucks

    try:
        progress(job_id, 1, "Downloading source video", device="cpu")
        with tempfile.TemporaryDirectory(prefix="somgov-vision-") as tmp:
            src = download_original(scene, Path(tmp) / "original.mp4")

            def on_prog(pct: float, msg: str, cursor):
                report_progress(job_id, max(2.0, float(pct)), msg, cursor=cursor, device=str(settings.get("device")))

            progress(job_id, 2, "Starting detection", device="cpu")
            result = analyze_video(src, settings=settings, on_progress=on_prog)

            if _last_report["thread"]:
                _last_report["thread"].join(timeout=30)  # a late reply must not overwrite the next step
            progress(job_id, 92, "Encoding playback copy", device="cpu")
            preview_path = generate_preview_mp4(src, Path(tmp) / "preview.mp4")
            keys = write_outputs(str(scene_id), result, preview_path=preview_path)
            tracks, stats = result["tracks"], result["stats"]
            complete(
                job_id,
                {
                    **{k: v for k, v in keys.items() if v is not None},
                    "duration": tracks["duration_s"],
                    "fps": tracks["fps"],
                    "width": tracks["width"],
                    "height": tracks["height"],
                    "totalVehicles": stats["tracks_total"],
                    "recognizedPlates": 0,
                    "recognitionRate": None,
                    "processingDevice": tracks["models"]["device"],
                    "perf": stats,
                },
            )
            print(f"OK job={job_id} scene={scene_id} stats={stats} models={tracks['models']}", flush=True)
    except Exception as exc:  # noqa: BLE001
        print(f"FAIL job={job_id}: {exc}", file=sys.stderr, flush=True)
        try:
            fail(job_id, str(exc), retry=not isinstance(exc, VideoRejected))
        except Exception as fail_exc:  # noqa: BLE001
            print(f"fail-report error: {fail_exc}", file=sys.stderr)


def main() -> int:
    try:
        sys.stdout.reconfigure(line_buffering=True)  # type: ignore[attr-defined]
        sys.stderr.reconfigure(line_buffering=True)  # type: ignore[attr-defined]
    except Exception:  # noqa: BLE001
        pass
    print(f"SOMGOV vision worker starting api={API} store={STORE} id={WORKER_ID}", flush=True)
    STORE.mkdir(parents=True, exist_ok=True)
    while True:
        try:
            payload = claim()
            if not payload.get("job"):
                time.sleep(POLL_SEC)
                continue
            job = payload.get("job") or {}
            print(f"claimed job={job.get('id')} scene={job.get('sceneId')}", flush=True)
            process_job(payload)
        except KeyboardInterrupt:
            print("shutdown", flush=True)
            return 0
        except Exception as exc:  # noqa: BLE001
            print(f"loop error: {exc}", file=sys.stderr, flush=True)
            time.sleep(POLL_SEC)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
