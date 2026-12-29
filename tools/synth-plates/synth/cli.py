"""Command line interface: python -m synth <command>."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .pipeline import GenerationError, generate
from .plate_render import FontProvider
from .spec import CATEGORY_ORDER, SPLITS, ConfigError, load_config, shrink_config, totals
from .splits import plan_dataset
from .validate import validate_dataset

DEFAULT_CONFIG = Path(__file__).resolve().parents[1] / "config" / "pilot.json"
REPO_ROOT = Path(__file__).resolve().parents[3]


def _load(args: argparse.Namespace) -> dict:
    cfg = load_config(args.config)
    if getattr(args, "confusable", False):
        cfg["identity_mode"] = "confusable"
    if getattr(args, "seed", None) is not None:
        cfg["master_seed"] = args.seed
    if getattr(args, "smoke", False):
        cfg = shrink_config(cfg, 1, list(cfg["derivative_profiles"][:1]))
    return cfg


def cmd_validate_config(args: argparse.Namespace) -> int:
    cfg = _load(args)
    t = totals(cfg)
    print(f"config OK: {cfg['dataset_id']} seed={cfg['master_seed']} mode={cfg.get('identity_mode', 'simple')}")
    print(f"  base={t['base']} split={t['per_split']} derivatives={t['derivatives']} images={t['images']}")
    return 0


def cmd_plan(args: argparse.Namespace) -> int:
    cfg = _load(args)
    slots = plan_dataset(cfg)
    print(f"planned {len(slots)} base samples (no images rendered)")
    for cat in CATEGORY_ORDER:
        row = {s: sum(1 for x in slots if x.category == cat and x.split == s) for s in SPLITS}
        print(f"  {cat:<11} {row}")
    if args.show:
        for s in slots[: args.show]:
            assert s.identity
            print(f"  {s.base_id} {s.scene_id} {s.split:<5} {s.identity.exact_text!r} -> {s.identity.normalized} key={s.identity.ocr_key}")
    return 0


def cmd_generate(args: argparse.Namespace) -> int:
    cfg = _load(args)
    t = totals(cfg)
    if t["images"] > args.max_images:
        print(f"refusing: {t['images']} images exceeds --max-images {args.max_images}. Raise it explicitly to run a full pilot.", file=sys.stderr)
        return 2
    out = Path(args.out) if args.out else REPO_ROOT / "data" / "synthetic" / cfg["dataset_id"]
    fonts = FontProvider(args.font)
    generate(cfg, out, fonts, progress=(lambda b: print("  done", b)) if args.verbose else None)
    print(f"generated {t['images']} images -> {out}")
    return 0


def cmd_validate_dataset(args: argparse.Namespace) -> int:
    errs = validate_dataset(args.root)
    for e in errs[:50]:
        print("FAIL", e)
    print("dataset valid" if not errs else f"{len(errs)} problem(s)")
    return 0 if not errs else 1


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="synth", description="Synthetic DEMO plate dataset generator (fictional data only)")
    sub = p.add_subparsers(dest="cmd", required=True)

    def common(sp: argparse.ArgumentParser) -> None:
        sp.add_argument("--config", default=str(DEFAULT_CONFIG))
        sp.add_argument("--seed", type=int)
        sp.add_argument("--confusable", action="store_true", help="include O I B S Y and other OCR-confusable characters")
        sp.add_argument("--smoke", action="store_true", help="tiny config: 1 base per category and split, 1 derivative")

    a = sub.add_parser("validate-config")
    common(a)
    a.set_defaults(fn=cmd_validate_config)
    b = sub.add_parser("plan")
    common(b)
    b.add_argument("--show", type=int, default=0)
    b.set_defaults(fn=cmd_plan)
    c = sub.add_parser("generate")
    common(c)
    c.add_argument("--out")
    c.add_argument("--font", help="optional TrueType font path (never copied into the dataset; its hash is recorded)")
    c.add_argument("--max-images", type=int, default=100, help="safety cap; the full pilot is 480 images")
    c.add_argument("--verbose", action="store_true")
    c.set_defaults(fn=cmd_generate)
    d = sub.add_parser("validate-dataset")
    d.add_argument("root")
    d.set_defaults(fn=cmd_validate_dataset)
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        return args.fn(args)
    except (ConfigError, GenerationError, FileNotFoundError, json.JSONDecodeError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
