"""Generate Somali-style plate textures (known text for OCR GT).

  python apps/blender-cctv/scripts/make_plates.py
"""
from __future__ import annotations

from pathlib import Path

try:
    from PIL import Image, ImageDraw, ImageFont
except ImportError as exc:  # pragma: no cover
    raise SystemExit("Install Pillow: pip install Pillow") from exc

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "assets" / "plates"

PLATES = [
    "SO-1001",
    "SO-1002",
    "SO-1003",
    "SO-2101",
    "SO-2102",
    "SO-3301",
    "SO-4401",
    "SO-5501",
]


def render_plate(text: str, path: Path) -> None:
    # Somalia-inspired: white plate, blue left band, dark bold text
    w, h = 640, 220
    img = Image.new("RGB", (w, h), (250, 248, 242))
    draw = ImageDraw.Draw(img)
    # Blue band
    draw.rectangle([0, 0, 70, h], fill=(65, 137, 221))
    # White star hint (simple)
    draw.polygon([(35, 55), (42, 75), (62, 75), (46, 88), (52, 108), (35, 95), (18, 108), (24, 88), (8, 75), (28, 75)], fill=(255, 255, 255))
    # Border
    draw.rectangle([78, 10, w - 10, h - 10], outline=(25, 25, 25), width=8)
    font = None
    for name in ("arialbd.ttf", "arial.ttf", "seguiui.ttf", "DejaVuSans-Bold.ttf"):
        try:
            font = ImageFont.truetype(name, 110)
            break
        except OSError:
            continue
    if font is None:
        font = ImageFont.load_default()
    bbox = draw.textbbox((0, 0), text, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    x = 78 + (w - 78 - 10 - tw) // 2
    y = (h - th) // 2 - 6
    draw.text((x, y), text, fill=(20, 20, 20), font=font)
    # Small "SOMALIA" legend
    small = None
    for name in ("arial.ttf", "segoeui.ttf"):
        try:
            small = ImageFont.truetype(name, 22)
            break
        except OSError:
            continue
    if small:
        draw.text((x, 16), "SOMALIA", fill=(40, 40, 40), font=small)
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for text in PLATES:
        render_plate(text, OUT / f"{text}.png")
        print("wrote", OUT / f"{text}.png")


if __name__ == "__main__":
    main()
