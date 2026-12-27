"""SOMGOV CV worker.

Claims RGB frame jobs from the SOMGOV API, runs the existing YOLO + EasyOCR
ANPR pipeline on the real frame pixels, and submits detections and plate reads.

Rules this worker follows:
- It only sees the frame image the API serves. It never reads CARLA ground truth.
- Every record it posts is for a simulated-source frame; the server stores plate
  reads with plateOcrStatus BLOCKED.
- The token comes from the environment only and is never printed.

Configuration (environment variables):
  SOMGOV_API        API base URL, e.g. https://<tunnel>.trycloudflare.com
  CV_INGEST_TOKEN   worker token (must match the API's CV_INGEST_TOKEN)
  CV_WORKER_ID      worker identity: letters, digits, . _ - (max 64)
  CV_SIMULATION_ID  optional claim filter, e.g. sim-carla-town10hd-001
  CV_DEVICE         ultralytics device, default 0
  CV_OCR_GPU        1 or 0, default 1

Usage:
  python -m carla_cctv.cv_worker --once            # process at most one job
  python -m carla_cctv.cv_worker --max-jobs 5 --idle-exit-s 60
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import time
from typing import Any

import cv2
import numpy as np
import requests

from carla_cctv.anpr_pipeline import AnprPipeline

WORKER_VERSION = "cv_worker-1"
ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
PLATE_RE = re.compile(r"^[A-Z0-9-]{3,16}$")
VALID_OCR_STATUS = {"OK", "LOW_CONFIDENCE", "UNREADABLE", "NO_PLATE"}


def _clamp01(value: Any) -> float:
    return max(0.0, min(1.0, float(value)))


def _headers(token: str, worker_id: str | None = None) -> dict[str, str]:
    headers = {"x-cv-token": token}
    if worker_id:
        headers["x-worker-id"] = worker_id
    return headers


def heartbeat(sess: requests.Session, api: str, token: str, worker_id: str, gpu_name: str | None) -> dict:
    body: dict[str, Any] = {"workerId": worker_id, "kind": "colab", "version": WORKER_VERSION}
    if gpu_name:
        body["gpuName"] = gpu_name[:128]
    r = sess.post(f"{api}/cv/workers/heartbeat", json=body, headers=_headers(token), timeout=30)
    r.raise_for_status()
    return r.json()


def claim(sess: requests.Session, api: str, token: str, worker_id: str, simulation_id: str | None) -> dict | None:
    body: dict[str, Any] = {"workerId": worker_id}
    if simulation_id:
        body["simulationId"] = simulation_id
    r = sess.post(f"{api}/cv/jobs/claim", json=body, headers=_headers(token), timeout=30)
    r.raise_for_status()
    return r.json().get("job")


def fetch_image(sess: requests.Session, api: str, token: str, worker_id: str, job: dict) -> bytes:
    r = sess.get(f"{api}{job['imagePath']}", headers=_headers(token, worker_id), timeout=120)
    r.raise_for_status()
    data = r.content
    digest = hashlib.sha256(data).hexdigest()
    if digest != job["sha256"]:
        raise RuntimeError(f"image sha256 mismatch: got {digest[:12]} expected {job['sha256'][:12]}")
    return data


def decode_bgr(data: bytes, job: dict) -> np.ndarray:
    bgr = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if bgr is None:
        raise RuntimeError("frame bytes could not be decoded")
    h, w = bgr.shape[:2]
    if job.get("width") and job.get("height") and (w, h) != (int(job["width"]), int(job["height"])):
        raise RuntimeError(f"decoded size {w}x{h} does not match job {job['width']}x{job['height']}")
    return bgr


def build_result(results: list, worker_id: str, pipeline_ms: float) -> dict:
    """Map AnprResult rows to the API result schema (detections + plate reads)."""
    detections: list[dict] = []
    plate_reads: list[dict] = []
    for r in results:
        x1, y1, x2, y2 = (float(v) for v in r.vehicle_xyxy)
        detections.append(
            {
                "class": str(r.vehicle_class)[:32] or "vehicle",
                "confidence": _clamp01(r.vehicle_confidence),
                "bbox": [x1, y1, x2, y2],
            }
        )
        # A plate read needs a crop to hash. No plate box or no crop means no read.
        if r.plate_xyxy is None or r.crop_bgr is None:
            continue
        ok, buf = cv2.imencode(".png", r.crop_bgr)
        if not ok:
            continue
        status = r.status if r.status in VALID_OCR_STATUS else "UNREADABLE"
        plate = r.plate_normalized if PLATE_RE.match(r.plate_normalized or "") else None
        if status in ("OK", "LOW_CONFIDENCE") and plate is None:
            status = "UNREADABLE"
        read: dict[str, Any] = {
            "ocrConfidence": _clamp01(r.ocr_confidence),
            "ocrStatus": status,
            "cropSha256": hashlib.sha256(buf.tobytes()).hexdigest(),
            "bbox": [float(v) for v in r.plate_xyxy],
        }
        if status in ("OK", "LOW_CONFIDENCE"):
            read["recognizedPlate"] = plate
        plate_reads.append(read)
    return {
        "workerId": worker_id,
        "inputSource": "rgb-crop",
        "detections": detections,
        "plateReads": plate_reads,
        "latenciesMs": {"pipeline_total": round(float(pipeline_ms), 2)},
    }


def process_job(sess, api, token, worker_id, pipeline: AnprPipeline, job: dict) -> dict:
    job_id = job["id"]
    print(f"JOB_CLAIMED id={job_id} frame={job['frameId']} attempt={job['attempt']}", flush=True)
    try:
        data = fetch_image(sess, api, token, worker_id, job)
        print(f"IMAGE_OK bytes={len(data)} sha={job['sha256'][:12]}", flush=True)
        bgr = decode_bgr(data, job)
        t0 = time.time()
        results = pipeline.process(bgr, conf=0.35)
        pipeline_ms = (time.time() - t0) * 1000.0
        payload = build_result(results, worker_id, pipeline_ms)
        statuses = [r.status for r in results]
        print(
            f"PIPELINE status={pipeline.status!r} vehicles={len(payload['detections'])} "
            f"plate_reads={len(payload['plateReads'])} ocr_statuses={statuses} ms={pipeline_ms:.0f}",
            flush=True,
        )
        r = sess.post(f"{api}/cv/jobs/{job_id}/result", json=payload, headers=_headers(token), timeout=60)
        if r.status_code >= 400:
            raise RuntimeError(f"result HTTP {r.status_code}: {r.text[:300]}")
        body = r.json()
        print(f"RESULT_OK http={r.status_code} body={json.dumps(body)[:300]}", flush=True)
        return {"jobId": job_id, "frameId": job["frameId"], "outcome": "done", "pipelineStatus": pipeline.status,
                "vehicles": len(payload["detections"]), "plateReads": len(payload["plateReads"]),
                "ocrStatuses": statuses, "response": body}
    except Exception as exc:  # noqa: BLE001 - every failure is reported to the API
        message = str(exc)[:300]
        print(f"JOB_FAILED id={job_id} error={message}", flush=True)
        try:
            fr = sess.post(
                f"{api}/cv/jobs/{job_id}/fail",
                json={"workerId": worker_id, "error": message},
                headers=_headers(token),
                timeout=30,
            )
            print(f"FAIL_REPORTED http={fr.status_code} body={fr.text[:200]}", flush=True)
        except Exception as report_exc:  # noqa: BLE001
            print(f"FAIL_REPORT_ERROR {report_exc}", flush=True)
        return {"jobId": job_id, "frameId": job["frameId"], "outcome": "failed", "error": message}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="SOMGOV CV worker")
    parser.add_argument("--once", action="store_true", help="process at most one job")
    parser.add_argument("--max-jobs", type=int, default=0, help="stop after N jobs (0 = no limit)")
    parser.add_argument("--idle-exit-s", type=float, default=0, help="exit after this many idle seconds (0 = never)")
    parser.add_argument("--log", default="", help="append one JSON line per job to this file")
    args = parser.parse_args(argv)

    api = os.environ.get("SOMGOV_API", "").rstrip("/")
    token = os.environ.get("CV_INGEST_TOKEN", "")
    worker_id = os.environ.get("CV_WORKER_ID", "")
    simulation_id = os.environ.get("CV_SIMULATION_ID") or None
    device_raw = os.environ.get("CV_DEVICE", "0")
    device: str | int = int(device_raw) if device_raw.isdigit() else device_raw
    ocr_gpu = os.environ.get("CV_OCR_GPU", "1") == "1"

    if not api.startswith("https://") and not api.startswith("http://"):
        print("CONFIG_ERROR SOMGOV_API missing or not a URL", flush=True)
        return 2
    if not token:
        print("CONFIG_ERROR CV_INGEST_TOKEN missing", flush=True)
        return 2
    if not ID_RE.match(worker_id):
        print("CONFIG_ERROR CV_WORKER_ID must match [A-Za-z0-9._-]{1,64}", flush=True)
        return 2

    gpu_name = None
    try:
        import torch

        if torch.cuda.is_available():
            gpu_name = torch.cuda.get_device_name(0)
    except Exception:  # noqa: BLE001
        pass
    print(f"WORKER_START id={worker_id} api={api} token_len={len(token)} gpu={gpu_name}", flush=True)

    t0 = time.time()
    pipeline = AnprPipeline(device=device, ocr_gpu=ocr_gpu)
    print(f"PIPELINE_INIT status={pipeline.status!r} init_ms={(time.time() - t0) * 1000:.0f}", flush=True)

    sess = requests.Session()
    jobs_done = 0
    idle_since = time.time()
    while True:
        heartbeat(sess, api, token, worker_id, gpu_name)
        job = claim(sess, api, token, worker_id, simulation_id)
        if not job:
            if args.once:
                print("NO_JOB queued=0 for claim filter", flush=True)
                return 0
            if args.idle_exit_s and time.time() - idle_since > args.idle_exit_s:
                print("IDLE_EXIT", flush=True)
                return 0
            time.sleep(5)
            continue
        idle_since = time.time()
        outcome = process_job(sess, api, token, worker_id, pipeline, job)
        jobs_done += 1
        if args.log:
            with open(args.log, "a", encoding="utf-8") as fh:
                fh.write(json.dumps({"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), **outcome}) + "\n")
        if args.once or (args.max_jobs and jobs_done >= args.max_jobs):
            return 0


if __name__ == "__main__":
    sys.exit(main())
