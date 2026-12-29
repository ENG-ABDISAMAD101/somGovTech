"""Render the Somali plate texture (T_SomaliLicensePlate.png) for MOG-1234.

Texture aspect matches the plate face 0.29 m x 0.12 m (2.4167 : 1) so the UVs do not stretch the text.
The text is part of the texture the material uses; it is not drawn onto any CARLA camera frame.
Run with the system Python (needs Pillow): python make_plate_texture.py <out_dir>
"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

PLATE_TEXT = "MOG-1234"
W, H = 1160, 480  # 2.4167:1, same ratio as 29 cm x 12 cm
out_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(".")
out_dir.mkdir(parents=True, exist_ok=True)

img = Image.new("RGB", (W, H), (246, 246, 240))  # off-white reflective base
d = ImageDraw.Draw(img)

# Outer border (dark) and inner border line
d.rectangle([0, 0, W - 1, H - 1], outline=(25, 25, 25), width=14)
d.rectangle([34, 34, W - 35, H - 35], outline=(40, 40, 40), width=4)

FONT_FILE = None
for name in ("arialbd.ttf", "DejaVuSans-Bold.ttf", "arial.ttf"):
    try:
        ImageFont.truetype(name, 20)
        FONT_FILE = name
        break
    except OSError:
        continue
if FONT_FILE is None:
    raise SystemExit("No TrueType font found for plate text")

# Largest size whose text fits 80% width and 55% height inside the border.
size = 300
while True:
    font = ImageFont.truetype(FONT_FILE, size)
    bbox = d.textbbox((0, 0), PLATE_TEXT, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    if tw <= W * 0.80 and th <= H * 0.55:
        break
    size -= 4
print("FONT", FONT_FILE, "size", size, "text_px", tw, th)
x = (W - tw) // 2 - bbox[0]
y = (H - th) // 2 - bbox[1]
d.text((x, y), PLATE_TEXT, font=font, fill=(10, 10, 10))

# Bolt holes (painted dark so they read as holes in the texture; geometry bolts are separate)
for bx, by in ((70, 70), (W - 70, 70), (70, H - 70), (W - 70, H - 70)):
    d.ellipse([bx - 14, by - 14, bx + 14, by + 14], fill=(60, 60, 60))

path = out_dir / "T_SomaliLicensePlate.png"
img.save(path)
print("TEXTURE", path, img.size, "text=" + PLATE_TEXT)
