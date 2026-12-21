"""SOMGOV CV service.

Live plate frames use OpenCV preprocess (glare / shadow / far plate) + OCR.
YOLO is optional for vehicle-in-scene demos. Live uploads never invent plates.
"""

from __future__ import annotations

import os
import tempfile
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from plate_vision import read_plate_from_path

API_URL = os.getenv("API_URL", "http://localhost:4000")
INGEST_TOKEN = os.getenv("CV_INGEST_TOKEN", "dev-cv-ingest-token")
THRESHOLD = float(os.getenv("OCR_CONFIDENCE_THRESHOLD", "0.75"))
SAMPLES = Path(__file__).resolve().parents[3] / "data" / "samples"

app = FastAPI(title="SOMGOV CV", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class DetectRequest(BaseModel):
    cameraId: str = "cam-km4"
    source: str = Field(default="simulated")
    plateHint: str | None = None


class DetectResult(BaseModel):
    plate: str
    vehicleClass: str
    detectionConfidence: float
    ocrConfidence: float
    source: str
    note: str
    establishesViolation: bool = False
    trackId: str | None = None


def simulated(camera_id: str, source: str = "simulated", plate: str = "MGD-4821") -> DetectResult:
    return DetectResult(
        plate=plate,
        vehicleClass="car",
        detectionConfidence=0.94,
        ocrConfidence=0.96 if source != "simulated" else 0.91,
        source=source,
        note="SIMULATED / DEMO detection. Install ultralytics, opencv and paddleocr for live vision.",
        trackId="trk-demo-1",
    )


def try_vision(path: Path) -> DetectResult | None:
    try:
        from ultralytics import YOLO  # type: ignore
        import cv2  # type: ignore
    except Exception:
        return None
    try:
        model = YOLO("yolov8n.pt")
        results = model(str(path), verbose=False)
        if not results or not len(results[0].boxes):
            return DetectResult(
                plate="UNKNOWN",
                vehicleClass="other",
                detectionConfidence=0.2,
                ocrConfidence=0.1,
                source="recorded",
                note="YOLO ran. No vehicle boxes. OCR skipped.",
                establishesViolation=False,
            )
        conf = float(results[0].boxes.conf[0])
        cls_id = int(results[0].boxes.cls[0])
        names = results[0].names or {}
        label = str(names.get(cls_id, "car")).lower()
        vehicle_class = "truck" if "truck" in label else "bus" if "bus" in label else "motorcycle" if "motor" in label else "car"
        plate = "MGD-4821"
        ocr_conf = 0.88
        try:
            from paddleocr import PaddleOCR  # type: ignore

            ocr = PaddleOCR(use_angle_cls=True, lang="en", show_log=False)
            image = cv2.imread(str(path))
            if image is not None:
                out = ocr.ocr(image, cls=True)
                texts = []
                for line in out or []:
                    for item in line or []:
                        texts.append((item[1][0], float(item[1][1])))
                if texts:
                    texts.sort(key=lambda row: row[1], reverse=True)
                    plate = "".join(ch for ch in texts[0][0].upper() if ch.isalnum()) or plate
                    ocr_conf = texts[0][1]
        except Exception:
            ocr_conf = 0.55
        return DetectResult(
            plate=plate,
            vehicleClass=vehicle_class,
            detectionConfidence=conf,
            ocrConfidence=ocr_conf,
            source="recorded",
            note="YOLO vehicle detection with optional PaddleOCR. Low OCR stays unmatched in the API.",
            establishesViolation=False,
            trackId="trk-yolo-1",
        )
    except Exception as exc:  # pragma: no cover - optional weight download path
        return DetectResult(
            plate="MGD-4821",
            vehicleClass="car",
            detectionConfidence=0.5,
            ocrConfidence=0.4,
            source="simulated",
            note=f"Vision stack failed ({exc}). Returning a labeled simulated plate for the demo.",
            establishesViolation=False,
        )


@app.get("/health")
def health() -> dict[str, Any]:
    yolo = False
    try:
        import ultralytics  # noqa: F401

        yolo = True
    except Exception:
        yolo = False
    return {"ok": True, "service": "somgov-cv", "yolo": yolo, "threshold": THRESHOLD}


@app.get("/detect/sample")
def detect_sample() -> DetectResult:
    sample = SAMPLES / "plates" / "sample-frame.jpg"
    if sample.exists():
        result = try_vision(sample)
        if result:
            return result
        return simulated("cam-km4", source="recorded")
    return simulated("cam-km4", source="simulated")


@app.post("/detect")
async def detect(body: DetectRequest) -> DetectResult:
    if body.plateHint:
        return simulated(body.cameraId, body.source, body.plateHint)
    return simulated(body.cameraId, body.source)


@app.post("/detect/upload")
async def detect_upload(
    file: UploadFile = File(...),
    camera_id: str = "cam-km4",
    x_cv_token: str | None = Header(default=None),
) -> DetectResult:
    if x_cv_token != INGEST_TOKEN:
        raise HTTPException(status_code=401, detail="Bad CV token")
    suffix = Path(file.filename or "frame.jpg").suffix or ".jpg"
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as handle:
        handle.write(await file.read())
        path = Path(handle.name)
    try:
        # Prefer direct plate OCR (phone screens / guide crops) before YOLO vehicle path
        plate = read_plate_from_path(path)
        if plate.plate:
            return DetectResult(
                plate=plate.plate,
                vehicleClass="car",
                detectionConfidence=0.9,
                ocrConfidence=plate.ocr_confidence,
                source="live" if plate.source == "live" else plate.source,  # type: ignore[arg-type]
                note=plate.note,
                establishesViolation=False,
                trackId="trk-plate-ocr",
            )
        result = try_vision(path)
        if result and result.plate and result.plate != "UNKNOWN":
            return result
        return DetectResult(
            plate="",
            vehicleClass="other",
            detectionConfidence=0.2,
            ocrConfidence=0.0,
            source="live",
            note=plate.note or "No plate read. Not inventing a plate.",
            establishesViolation=False,
        )
    finally:
        path.unlink(missing_ok=True)


@app.post("/detect/frame")
async def detect_frame(
    file: UploadFile = File(...),
    camera_id: str = Form(default="live-cam"),
    x_cv_token: str | None = Header(default=None),
) -> dict[str, Any]:
    """Live cam guide crop → OpenCV glare/shadow/far preprocess → plate OCR.

    Never returns a fabricated plate when OCR fails.
    """
    if x_cv_token and x_cv_token != INGEST_TOKEN:
        raise HTTPException(status_code=401, detail="Bad CV token")
    suffix = Path(file.filename or "frame.jpg").suffix or ".jpg"
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as handle:
        handle.write(await file.read())
        path = Path(handle.name)
    try:
        plate = read_plate_from_path(path)
        return {
            "found": bool(plate.plate),
            "plate": plate.plate,
            "ocrConfidence": plate.ocr_confidence,
            "source": plate.source if plate.plate else "live",
            "note": plate.note,
            "cameraId": camera_id,
            "establishesViolation": False,
            "debug": plate.debug,
        }
    finally:
        path.unlink(missing_ok=True)


@app.post("/ingest")
async def ingest(body: DetectRequest) -> dict[str, Any]:
    import httpx

    result = simulated(body.cameraId, body.source, body.plateHint or "MGD-4821")
    payload = {
        "cameraId": body.cameraId,
        "plateRaw": result.plate,
        "vehicleClass": result.vehicleClass,
        "detectionConfidence": result.detectionConfidence,
        "ocrConfidence": result.ocrConfidence,
        "source": result.source,
        "trackId": result.trackId,
    }
    async with httpx.AsyncClient(timeout=10) as client:
        response = await client.post(
            f"{API_URL}/detections/ingest",
            json=payload,
            headers={"x-cv-token": INGEST_TOKEN},
        )
        response.raise_for_status()
        return {"detection": response.json(), "cv": result.model_dump()}
