from __future__ import annotations

import json
import os
import sys
import tempfile
import time
from pathlib import Path

import cv2
import requests

from .pipeline import analyze_video, clear_checkpoint
from .preview import extract_thumbnail_jpg, generate_preview_mp4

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


def fetch_registry_plates() -> list[str]:
    try:
        r = requests.get(f"{API}/vision/worker/registry-plates", headers=headers(), timeout=30)
        r.raise_for_status()
        plates = r.json().get("plates") or []
        return [str(p) for p in plates if p]
    except Exception as exc:  # noqa: BLE001
        print(f"registry plates fetch failed: {exc}", file=sys.stderr)
        return []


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
    raw_key = f"videos/{scene_id}/raw_tracks.json"
    report_key = f"videos/{scene_id}/report.json"
    thumb_key = f"videos/{scene_id}/thumbnail.jpg"
    preview_key = f"videos/{scene_id}/preview.mp4"

    _put_object(tracks_key, json.dumps(result["tracks"]).encode("utf-8"), "application/json")
    _put_object(raw_key, json.dumps(result["raw"]).encode("utf-8"), "application/json")
    report = {
        "stats": result["stats"],
        "meta": result["meta"],
        "perf": result.get("perf"),
        "models": result["tracks"].get("models"),
        "source": "recorded",
        "establishes_violation": False,
    }
    _put_object(report_key, json.dumps(report, indent=2).encode("utf-8"), "application/json")

    thumb = result.get("thumbnail_bgr")
    if thumb is not None:
        ok, enc = cv2.imencode(".jpg", thumb)
        if ok:
            _put_object(thumb_key, enc.tobytes(), "image/jpeg")
        else:
            thumb_key = ""
    else:
        thumb_key = ""

    preview_out: str | None = None
    if preview_path and preview_path.is_file():
        _put_object(preview_key, preview_path.read_bytes(), "video/mp4")
        preview_out = preview_key

    return {
        "tracksKey": tracks_key,
        "rawTracksKey": raw_key,
        "reportKey": report_key,
        "thumbnailKey": thumb_key or None,
        "previewVideoKey": preview_out,
    }


def process_job(payload: dict) -> None:
    job = payload.get("job") or {}
    scene = payload.get("scene") or {}
    job_id = job.get("id") or job.get("_id")
    scene_id = scene.get("id") or scene.get("_id") or job.get("sceneId")
    if not job_id or not scene_id:
        return

    settings = dict(scene.get("analysisSettings") or {})
    # CPU defaults — override only when unset
    settings.setdefault("sampleFps", float(os.environ.get("VISION_SAMPLE_FPS", "3")))  # 3 FPS sample keeps CPU jobs under ~15–25 min
    settings.setdefault("imgsz", int(os.environ.get("VISION_IMGSZ", "512")))
    settings.setdefault("inferenceBackend", os.environ.get("VISION_INFERENCE_BACKEND", "auto"))
    settings.setdefault("vehicleModel", os.environ.get("VISION_VEHICLE_MODEL", "yolo11n"))
    settings.setdefault("device", "cpu")

    resume_cursor = job.get("cursor") if isinstance(job.get("cursor"), dict) else None

    try:
        progress(job_id, 1, "Downloading source video", device="cpu")
        with tempfile.TemporaryDirectory(prefix="somgov-vision-") as tmp:
            src = download_original(scene, Path(tmp) / "original.mp4")
            video_path = src

            def on_prog(pct: float, msg: str, cursor):
                progress(
                    job_id,
                    float(pct),
                    msg,
                    cursor=cursor,
                    device=str(settings.get("device") or "cpu"),
                )

            progress(job_id, 4, "Loading registry plates", device="cpu")
            registry = fetch_registry_plates()
            print(f"registry plates={len(registry)} settings={settings}", flush=True)
            progress(job_id, 5, "Starting detection", device="cpu")
            result = analyze_video(
                video_path,
                settings=settings,
                on_progress=on_prog,
                registry_plates=registry,
                scene_id=str(scene_id),
                resume_cursor=resume_cursor,
            )

            progress(job_id, 93, "Encoding preview + thumbnail", device="cpu")
            preview_path = generate_preview_mp4(video_path, Path(tmp) / "preview.mp4")
            # Prefer ffmpeg thumbnail when available; else pipeline thumb
            ff_thumb = extract_thumbnail_jpg(video_path, Path(tmp) / "thumb.jpg", at_s=1.0)
            if ff_thumb is not None and result.get("thumbnail_bgr") is None:
                img = cv2.imread(str(ff_thumb))
                if img is not None:
                    result["thumbnail_bgr"] = img

            keys = write_outputs(str(scene_id), result, preview_path=preview_path)
            meta = result["meta"]
            complete(
                job_id,
                {
                    "tracksKey": keys["tracksKey"],
                    "rawTracksKey": keys["rawTracksKey"],
                    "reportKey": keys["reportKey"],
                    "thumbnailKey": keys.get("thumbnailKey"),
                    "previewVideoKey": keys.get("previewVideoKey"),
                    "analyzedVideoKey": None,
                    "duration": meta["duration"],
                    "fps": meta["fps"],
                    "width": meta["width"],
                    "height": meta["height"],
                    "totalVehicles": meta["totalVehicles"],
                    "recognizedPlates": meta["recognizedPlates"],
                    "recognitionRate": meta["recognitionRate"],
                    "processingDevice": meta["processingDevice"],
                    "perf": result.get("perf"),
                },
            )
            clear_checkpoint(result.get("checkpoint_path"))
            print(
                f"OK job={job_id} scene={scene_id} tracks={meta['totalVehicles']} "
                f"plates={meta['recognizedPlates']} backend={meta.get('inferenceBackend')} "
                f"sampleFps={meta.get('sampleFps')} secs={result.get('perf', {}).get('processing_seconds')}",
                flush=True,
            )
    except Exception as exc:  # noqa: BLE001
        print(f"FAIL job={job_id}: {exc}", file=sys.stderr)
        try:
            fail(job_id, str(exc), retry=True)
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
    # Warm YOLO + OCR once so first job does not pay cold-start mid-claim
    try:
        from .models import get_yolo
        from .pipeline import _reader

        get_yolo(os.environ.get("VISION_VEHICLE_MODEL", "yolo11n"), device="cpu", backend=os.environ.get("VISION_INFERENCE_BACKEND", "auto"))
        print(f"ocr warm engine={_reader().engine}", flush=True)
    except Exception as exc:  # noqa: BLE001
        print(f"model warm-up deferred: {exc}", flush=True)

    while True:
        try:
            payload = claim()
            if not payload.get("job"):
                time.sleep(POLL_SEC)
                continue
            job = payload.get("job") or {}
            print(f"claimed job={job.get('id')} scene={job.get('sceneId')} cursor={job.get('cursor')}", flush=True)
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
