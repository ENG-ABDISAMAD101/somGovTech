"""End-to-end generation: plan -> render -> degrade -> encode -> validate -> stream to disk."""

from __future__ import annotations

import io
import json
from pathlib import Path
from typing import Any, Callable

import numpy as np
from PIL import Image
from PIL.PngImagePlugin import PngInfo

from . import GENERATOR_VERSION, NOTICE, SCHEMA
from .augment import apply_degradations, encode_jpeg, sample_params
from .fixtures import build_fixtures, verify_fixtures
from .geometry import clip_box, points_bbox, to_yolo
from .identity import rng_for
from .plate_render import FontProvider, PlateRender, render_plate
from .scene import render_scene
from .spec import CATEGORIES, SPLITS, totals, validate_config
from .splits import Slot, plan_dataset
from .validate import check_leakage, check_sample, rectify
from .writers import DatasetWriter, canonical_json, data_yaml, dataset_notice, environment_info, peak_rss_mb, sha256_bytes, yolo_line


class GenerationError(RuntimeError):
    pass


def _ocr_crop(spec, img: Image.Image, ocr_quad: np.ndarray) -> Image.Image:
    x0, y0, x1, y1 = spec.ocr_box
    out_h = 128 if spec.two_line else 64
    out_w = round(out_h * (x1 - x0) / (y1 - y0))
    return rectify(img, ocr_quad, (out_w, out_h))


def _png_bytes(img: Image.Image) -> bytes:
    info = PngInfo()
    info.add_text("synthetic", "SYNTHETIC-DEMO: fictional plate crop, not government-issued")
    bio = io.BytesIO()
    img.save(bio, "PNG", pnginfo=info, compress_level=6)
    return bio.getvalue()


def _make_sample(cfg: dict[str, Any], slot: Slot, deriv: int, profile_name: str, plate: PlateRender, fonts: FontProvider, rejections: list[dict[str, Any]]):
    spec = CATEGORIES[slot.category]
    th = cfg["thresholds"]
    sample_id = f"{slot.base_id}-a{deriv:02d}"
    for attempt in range(th["max_retries"] + 1):
        key = f"{cfg['master_seed']}|sample|{sample_id}|{attempt}"
        rng = rng_for(cfg["master_seed"], "sample", sample_id, attempt)
        params = sample_params(cfg["profiles"][profile_name], spec, th, rng, tuple(cfg["image_size"]))
        scene = render_scene(spec, plate, params, rng)
        final, rec = apply_degradations(scene.image, params, scene, rng)
        data = encode_jpeg(final, params["jpeg_quality"])
        decoded = Image.open(io.BytesIO(data)).convert("RGB")
        fails, meas = check_sample(spec, decoded, scene.plate_quad, scene.strip_quad, scene.vehicle_box, scene.h_total, scene.info["corner_shift_frac"], rec["occlusion"], fonts, th)
        if fails:
            rejections.append({"sample_id": sample_id, "attempt": attempt, "reasons": fails})
            continue
        return sample_id, key, attempt, params, scene, rec, data, decoded, meas
    raise GenerationError(f"{sample_id}: rejected {th['max_retries'] + 1} times: {rejections[-1]['reasons']}")


def generate(cfg: dict[str, Any], out_dir: str | Path, fonts: FontProvider | None = None, progress: Callable[[str], None] | None = None) -> dict[str, Any]:
    validate_config(cfg)
    out = Path(out_dir)
    if out.exists() and any(out.iterdir()):
        raise GenerationError(f"output directory is not empty: {out} (refusing to overwrite or delete anything)")
    out.mkdir(parents=True, exist_ok=True)
    fonts = fonts or FontProvider()
    w = DatasetWriter(out)
    slots = plan_dataset(cfg)
    fx = build_fixtures(cfg, slots)
    fx_errs = verify_fixtures(fx, {s.identity.normalized for s in slots if s.identity})
    if fx_errs:
        raise GenerationError("fixture verification failed: " + "; ".join(fx_errs[:5]))
    profiles = ["clean"] + list(cfg["derivative_profiles"])
    tsv: dict[str, list[str]] = {s: ["path\texact_text\tnormalized_text"] for s in SPLITS}
    records: list[dict[str, Any]] = []
    rejections: list[dict[str, Any]] = []
    meas_all: list[dict[str, float]] = []
    quad_cache: dict[str, Any] = {}

    for slot in slots:
        spec = CATEGORIES[slot.category]
        ident = slot.identity
        assert ident is not None
        plate = render_plate(spec, ident, fonts)
        for deriv, profile_name in enumerate(profiles):
            sample_id, key, attempt, params, scene, rec, data, decoded, meas = _make_sample(cfg, slot, deriv, profile_name, plate, fonts, rejections)
            W, H = cfg["image_size"]
            pbox = clip_box(points_bbox(scene.plate_quad), W, H)
            vbox = clip_box(scene.vehicle_box, W, H)
            split = slot.split
            img_rel_v = f"vehicle_det/images/{split}/{sample_id}.jpg"
            img_rel_p = f"plate_det/images/{split}/{sample_id}.jpg"
            w.write(img_rel_v, data)
            w.write(img_rel_p, data)  # YOLO needs labels beside images per task, so the scene image is stored for each task
            w.write_text(f"vehicle_det/labels/{split}/{sample_id}.txt", yolo_line(spec.class_id, to_yolo(vbox, W, H)))
            w.write_text(f"plate_det/labels/{split}/{sample_id}.txt", yolo_line(0, to_yolo(pbox, W, H)))
            crop_rel = f"ocr/images/{split}/{sample_id}.png"
            w.write(crop_rel, _png_bytes(_ocr_crop(spec, decoded, scene.ocr_quad)))
            tsv[split].append(f"{crop_rel}\t{ident.exact_text.replace(chr(10), chr(92) + 'n')}\t{ident.normalized}")
            record = {
                "schema": SCHEMA,
                "notice": NOTICE,
                "sample_id": sample_id,
                "base_id": slot.base_id,
                "scene_id": slot.scene_id,
                "derivative": deriv,
                "is_augmented_derivative": deriv > 0,
                "profile": profile_name,
                "split": split,
                "category": slot.category,
                "category_class_id": spec.class_id,
                "subtype": ident.subtype,
                "plate": {
                    "exact_text": ident.exact_text,
                    "normalized": ident.normalized,
                    "ocr_key": ident.ocr_key,
                    "display": ident.exact_text.replace("\n", " / "),
                    "lines": len(ident.lines),
                    "hard_chars": ident.hard,
                    "identity_mode": cfg.get("identity_mode", "simple"),
                },
                "demo": {"lines": list(spec.strip_lines), **{k: round(meas[k], 4) for k in ("text_height_px", "text_height_measured_px", "text_height_geometric_px", "text_contrast", "strip_visible", "strip_in_frame", "strip_unoccluded", "strip_segments_ok", "strip_ncc", "strip_band_px")}},
                "plate_quad": np.round(scene.plate_quad, 2).tolist(),
                "ocr_quad": np.round(scene.ocr_quad, 2).tolist(),
                "strip_quad": np.round(scene.strip_quad, 2).tolist(),
                "plate_bbox_px": [round(v, 2) for v in pbox],
                "vehicle_bbox_px": [round(v, 2) for v in vbox],
                "image": {"w": W, "h": H, "file": img_rel_v, "jpeg_quality": params["jpeg_quality"]},
                "scene": {k: (np.round(v, 3).tolist() if isinstance(v, (list, np.ndarray)) else (round(v, 3) if isinstance(v, float) else v)) for k, v in scene.info.items()},
                "augmentation": {"rng_key": key, "attempt": attempt, "params": params, "applied": rec},
                "validation": {k: round(v, 4) for k, v in meas.items()},
                "source": "synthetic",
            }
            w.write_json(f"meta/{split}/{sample_id}.json", record)
            records.append(record)
            meas_all.append(meas)
        if progress:
            progress(slot.base_id)

    leak = check_leakage(records, cfg["thresholds"]["min_edit_distance"])
    if leak:
        raise GenerationError("leakage detected: " + "; ".join(leak[:5]))
    for split in SPLITS:
        w.write_text(f"ocr/labels.{split}.tsv", "\n".join(tsv[split]) + "\n")
    names = [c for c in sorted(CATEGORIES, key=lambda n: CATEGORIES[n].class_id)]
    w.write_text("vehicle_det/data.yaml", data_yaml(names))
    w.write_text("plate_det/data.yaml", data_yaml(["plate"]))
    for part in ("registry", "tax", "lookup_cases"):
        w.write_json(f"fixtures/{part}.json", fx[part])
    w.write_json(
        "splits.json",
        {
            "_notice": NOTICE,
            "scene_split": {s.scene_id: s.split for s in slots},
            "base_ids": {sp: [s.base_id for s in slots if s.split == sp] for sp in SPLITS},
            "plates": {sp: [s.identity.normalized for s in slots if s.split == sp and s.identity] for sp in SPLITS},
        },
    )
    w.write_text("DATASET_NOTICE.md", dataset_notice(cfg["dataset_id"]))

    per_cat = {c: {sp: len({r["base_id"] for r in records if r["category"] == c and r["split"] == sp}) for sp in SPLITS} for c in CATEGORIES}
    manifest = {
        "_notice": NOTICE,
        "not_for_production_training": True,
        "dataset_id": cfg["dataset_id"],
        "version": cfg["version"],
        "schema": SCHEMA,
        "generator_version": GENERATOR_VERSION,
        "master_seed": cfg["master_seed"],
        "config": cfg,
        "config_sha256": sha256_bytes(canonical_json(cfg)),
        "environment": environment_info(),
        "font": {"name": fonts.info.name, "sha256": fonts.info.sha256, "source": fonts.info.source, "redistributed": False},
        "expected": totals(cfg),
        "actual": {"images": len(records), "base": len({r["base_id"] for r in records}), "per_category_split": per_cat},
        "rejections": {"count": len(rejections), "detail": rejections},
        "measurements": {
            "min_bbox_iou": round(float(min(m["bbox_iou"] for m in meas_all)), 4),
            "min_demo_text_height_px": round(min(m["text_height_px"] for m in meas_all), 2),
            "min_demo_text_contrast": round(min(m["text_contrast"] for m in meas_all), 1),
            "min_strip_visible": round(min(m["strip_visible"] for m in meas_all), 4),
            "min_strip_ncc_supplementary": round(min(m["strip_ncc"] for m in meas_all), 4),
        },
        "files": dict(sorted(w.hashes.items())),
    }
    (out / "manifest.json").write_bytes(canonical_json(manifest))
    report = {"peak_rss_mb": peak_rss_mb(), "bytes_written": w.bytes_written + len(canonical_json(manifest)), "files": len(w.hashes) + 1, "note": "run-specific; excluded from reproducibility hashes"}
    (out / "run_report.json").write_bytes(canonical_json(report))
    return manifest
