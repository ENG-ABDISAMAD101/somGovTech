"""
Names each tracked vehicle (Bajaj, SUV, sedan, truck ...) with the UVH-26 RT-DETRv2-S model.

YOLO + ByteTrack still find and follow the vehicles; this model only looks at about
one frame per second and votes on what each track is. It is optional: without its
files under data/models the tracks are left as they were.

Model: iisc-aim/UVH-26 (trained on Bengaluru CCTV). Code: lyuwenyu/RT-DETR.
"""
from __future__ import annotations

import importlib
import os
import sys
import types
from collections import defaultdict
from pathlib import Path
from typing import Any, Callable

import cv2

ROOT = Path(os.environ.get("VISION_MODELS_DIR") or Path(__file__).resolve().parents[3] / "data" / "models")
WEIGHTS = ROOT / "uvh26-rtdetrv2s" / "UVH-26-MV-RT-DETRv2-S.pth"
SOURCE = ROOT / "rtdetr-source" / "RT-DETR-main" / "rtdetrv2_pytorch"

# Category ids in the checkpoint start at 1, in the order of the dataset's class list.
TYPES = {
    1: "hatchback", 2: "sedan", 3: "suv", 4: "muv", 5: "bus", 6: "truck", 7: "bajaj",
    8: "motorcycle", 9: "lcv", 10: "minibus", 11: "minibus", 12: "bicycle", 13: "van",
    14: None,  # "Others": not a name worth showing
}
BOX_THRESHOLD = 0.35
NAME_THRESHOLD = 0.45  # the best sighting must reach this before a type is shown
MATCH_IOU = 0.5
SECONDS_BETWEEN_LOOKS = 1.0

_model: Any = None


def available() -> bool:
    return WEIGHTS.is_file() and SOURCE.is_dir()


class _Stub(types.ModuleType):
    """Stands in for training-only packages that are not installed; inference never calls them."""

    __path__: list = []

    def __getattr__(self, name: str):
        if name.startswith("__"):
            raise AttributeError(name)
        return type(name, (), {"__init__": lambda self, *a, **k: None})


def _import_model_code():
    stubbed = []
    for name in (
        "faster_coco_eval", "faster_coco_eval.core", "faster_coco_eval.utils", "faster_coco_eval.core.mask",
        "faster_coco_eval.utils.pytorch", "pycocotools", "pycocotools.mask", "pycocotools.coco",
        "tensorboard", "torch.utils.tensorboard",
    ):
        parent, _, child = name.rpartition(".")
        if parent not in stubbed:
            try:
                importlib.import_module(name)
                continue
            except Exception:  # noqa: BLE001
                pass
        sys.modules[name] = _Stub(name)
        stubbed.append(name)
        if parent in stubbed:
            setattr(sys.modules[parent], child, sys.modules[name])
    sys.path.insert(0, str(SOURCE))
    try:
        from src.nn.backbone.presnet import PResNet
        from src.zoo.rtdetr.hybrid_encoder import HybridEncoder
        from src.zoo.rtdetr.rtdetr_postprocessor import RTDETRPostProcessor
        from src.zoo.rtdetr.rtdetrv2_decoder import RTDETRTransformerv2
    finally:
        sys.path.remove(str(SOURCE))
        for name in stubbed:  # other libraries must not mistake the stubs for the real packages
            sys.modules.pop(name, None)
    return PResNet, HybridEncoder, RTDETRTransformerv2, RTDETRPostProcessor


def _load():
    global _model
    if _model is not None:
        return _model
    import torch

    PResNet, HybridEncoder, Decoder, PostProcessor = _import_model_code()
    # weights_only: the file is a download, so it must not be able to run code while loading.
    checkpoint = torch.load(WEIGHTS, map_location="cpu", weights_only=True)
    state = checkpoint["ema"]["module"] if "ema" in checkpoint else checkpoint["model"]
    classes = state["decoder.enc_score_head.weight"].shape[0]
    network = torch.nn.ModuleDict(
        {
            "backbone": PResNet(depth=18, variant="d", freeze_at=-1, return_idx=[1, 2, 3], num_stages=4,
                                freeze_norm=False, pretrained=False),
            "encoder": HybridEncoder(in_channels=[128, 256, 512], feat_strides=[8, 16, 32], hidden_dim=256,
                                     use_encoder_idx=[2], num_encoder_layers=1, nhead=8, dim_feedforward=1024,
                                     dropout=0.0, enc_act="gelu", expansion=0.5, depth_mult=1, act="silu",
                                     eval_spatial_size=[640, 640]),
            "decoder": Decoder(num_classes=classes, feat_channels=[256, 256, 256], feat_strides=[8, 16, 32],
                               hidden_dim=256, num_levels=3, num_layers=3, num_queries=300, num_denoising=100,
                               label_noise_ratio=0.5, box_noise_scale=1.0, eval_idx=-1, num_points=[4, 4, 4],
                               cross_attn_method="default", query_select_method="default",
                               eval_spatial_size=[640, 640]),
        }
    )
    network.load_state_dict(state)
    network.eval()
    post = PostProcessor(num_classes=classes, use_focal_loss=True, num_top_queries=300).deploy()
    _model = (network, post)
    return _model


def _look(frame) -> list[tuple[int, tuple[float, float, float, float], float]]:
    """(category id, normalised x1 y1 x2 y2, score) for one frame."""
    import torch

    network, post = _load()
    rgb = cv2.cvtColor(cv2.resize(frame, (640, 640)), cv2.COLOR_BGR2RGB)
    tensor = torch.from_numpy(rgb).permute(2, 0, 1).float().div(255).unsqueeze(0)
    with torch.inference_mode():
        outputs = network["decoder"](network["encoder"](network["backbone"](tensor)))
        labels, boxes, scores = post(outputs, torch.tensor([[1.0, 1.0]]))
    keep = scores[0] > BOX_THRESHOLD
    return list(zip(labels[0][keep].tolist(), (tuple(b) for b in boxes[0][keep].tolist()), scores[0][keep].tolist()))


def _iou(box: dict[str, float], other: tuple[float, float, float, float]) -> float:
    x1, y1 = max(box["x"], other[0]), max(box["y"], other[1])
    x2, y2 = min(box["x"] + box["w"], other[2]), min(box["y"] + box["h"], other[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    union = box["w"] * box["h"] + (other[2] - other[0]) * (other[3] - other[1]) - inter
    return inter / union if union > 0 else 0.0


def _frames_to_look_at(tracks: list[dict[str, Any]], fps: float) -> list[int]:
    """One sampled frame per second, plus one for any short track those would miss."""
    step = max(1, int(round(fps * SECONDS_BETWEEN_LOOKS)))
    by_frame: dict[int, set[int]] = defaultdict(set)
    for index, track in enumerate(tracks):
        for sample in track["frames"]:
            by_frame[sample["frame"]].add(index)
    chosen: set[int] = set()
    due = 0
    for number in sorted(by_frame):
        if number >= due:
            chosen.add(number)
            due = number + step
    covered = {i for number in chosen for i in by_frame[number]}
    for index, track in enumerate(tracks):
        if index not in covered:
            biggest = max(track["frames"], key=lambda s: s["bbox"]["w"] * s["bbox"]["h"])
            chosen.add(biggest["frame"])
            covered |= by_frame[biggest["frame"]]
    return sorted(chosen)


def name_tracks(
    video_path: str | Path,
    tracks: list[dict[str, Any]],
    *,
    fps: float,
    on_progress: Callable[[int, int], None] | None = None,
) -> None:
    """Set class, label and vehicle_type on each track, in place."""
    wanted = _frames_to_look_at(tracks, fps)
    samples: dict[int, list[tuple[int, dict[str, float]]]] = defaultdict(list)
    for index, track in enumerate(tracks):
        for sample in track["frames"]:
            samples[sample["frame"]].append((index, sample["bbox"]))

    votes: list[dict[str, float]] = [defaultdict(float) for _ in tracks]
    best: list[dict[str, float]] = [defaultdict(float) for _ in tracks]
    cap = cv2.VideoCapture(str(video_path))
    position = 0
    for done, number in enumerate(wanted, start=1):
        # Track samples count frames from 1. Reading forward is exact; seeking in H.264 is not.
        while position < number - 1 and cap.grab():
            position += 1
        ok, frame = cap.read()
        position += 1
        if not ok:
            break
        found = _look(frame)
        for index, box in samples[number]:
            matches = [(score, label) for label, other, score in found if _iou(box, other) >= MATCH_IOU]
            if not matches:
                continue
            score, label = max(matches)
            name = TYPES.get(int(label))
            if name:
                votes[index][name] += score
                best[index][name] = max(best[index][name], score)
        if on_progress and done % 10 == 0:
            on_progress(done, len(wanted))
    cap.release()

    counters: dict[str, int] = defaultdict(int)
    for index, track in enumerate(tracks):
        name = max(votes[index], key=votes[index].get) if votes[index] else None
        if name and best[index][name] < NAME_THRESHOLD:
            name = None
        model_class = track["model_class"]
        shown = name or ("vehicle" if model_class in {"truck", "bus"} else model_class)
        counters[shown] += 1
        track.update(vehicle_type=name, mapped=False, label=f"{shown.upper()}-{counters[shown]:03d}")
        track["class"] = shown
