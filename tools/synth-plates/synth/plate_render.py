"""Flat DEMO plate rendering (Pillow only). No seals, emblems, QR codes, holograms or security features."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from .identity import Identity
from .spec import STRIP_CAP_PX, STRIP_LINE_GAP_PX, STRIP_MARGIN_PX, CategorySpec

MAGENTA = (222, 24, 160)
STRIP_BG = (10, 10, 10)
STRIP_FG = (255, 255, 255)
TRACKING_EM = 0.12
GROUP_GAP_EM = 0.6


@dataclass(frozen=True)
class FontInfo:
    name: str
    sha256: str
    source: str  # 'pillow-embedded' or 'user-supplied-path'


class FontProvider:
    """Default font is Pillow's embedded font (redistributable). System fonts are never copied or bundled."""

    def __init__(self, path: str | None = None) -> None:
        self._path = path
        self._cache: dict[int, ImageFont.FreeTypeFont] = {}
        probe = self.get(32)
        if path is None:
            data = probe.path.getvalue()  # type: ignore[union-attr]
            source = "pillow-embedded"
        else:
            data = Path(path).read_bytes()
            source = "user-supplied-path"
        fam, style = probe.getname()
        self.info = FontInfo(f"{fam} {style}", hashlib.sha256(data).hexdigest(), source)

    def get(self, size: int) -> ImageFont.FreeTypeFont:
        size = max(6, int(size))
        if size not in self._cache:
            if self._path is None:
                self._cache[size] = ImageFont.load_default(size)  # type: ignore[assignment]
            else:
                self._cache[size] = ImageFont.truetype(self._path, size)
        return self._cache[size]


def _text_width(font, text: str, tracking: float) -> float:
    return sum(font.getlength(ch) for ch in text) + tracking * max(0, len(text) - 1)


def _fit_font(fonts: FontProvider, text_for_width: str, max_w: float, max_h: float, tracking_em: float = TRACKING_EM, gap_em: float = GROUP_GAP_EM):
    """Largest font size whose rendering fits max_w x max_h."""
    for size in range(int(max_h * 1.25), 5, -1):
        font = fonts.get(size)
        width = _line_width(font, text_for_width, size, tracking_em, gap_em)
        asc, desc = font.getmetrics()
        if width <= max_w and (asc + desc) * 0.78 <= max_h:
            return font, size
    return fonts.get(6), 6


def _line_width(font, line: str, size: int, tracking_em: float, gap_em: float) -> float:
    total = 0.0
    parts = line.split(" ")
    for i, part in enumerate(parts):
        total += _text_width(font, part, tracking_em * size)
        if i:
            total += gap_em * size
    return total


def _draw_line(draw: ImageDraw.ImageDraw, font, size: int, line: str, cx: float, cy: float, fill) -> tuple[float, float, float, float]:
    """Centre a (possibly space-grouped) line on (cx, cy) with tracking. Returns its ink box."""
    width = _line_width(font, line, size, TRACKING_EM, GROUP_GAP_EM)
    x = cx - width / 2
    box = [1e9, 1e9, -1e9, -1e9]
    parts = line.split(" ")
    for i, part in enumerate(parts):
        if i:
            x += GROUP_GAP_EM * size
        for ch in part:
            draw.text((x, cy), ch, font=font, fill=fill, anchor="lm")
            bb = draw.textbbox((x, cy), ch, font=font, anchor="lm")
            box = [min(box[0], bb[0]), min(box[1], bb[1]), max(box[2], bb[2]), max(box[3], bb[3])]
            x += font.getlength(ch) + TRACKING_EM * size
    return tuple(box)  # type: ignore[return-value]


@dataclass
class PlateRender:
    image: Image.Image  # RGBA, canvas-sized
    ink_boxes: list[tuple[float, float, float, float]]  # per text line, canvas px
    spec: CategorySpec


@dataclass(frozen=True)
class LineInfo:
    text: str
    rows: tuple[int, int]  # glyph ink rows [y0, y1) inside the strip, canvas px
    cols: tuple[int, int]  # glyph ink columns [x0, x1) inside the strip, canvas px


@dataclass(frozen=True)
class StripLayout:
    """The clean DEMO strip: RGB image, white-glyph mask, the black text box, and the ink extent of each line."""

    image: Image.Image
    mask: Image.Image  # 'L', 255 on glyph pixels
    text_box: tuple[int, int, int, int]
    lines: tuple[LineInfo, ...]
    squash: float


_layout_cache: dict[tuple[str, str], StripLayout] = {}
STROKE = 3  # extra glyph weight (px) so the thin default font keeps contrast when downscaled
MIN_SQUASH = 0.5  # glyphs may be condensed to at most half their natural width


def _cap_font(fonts: FontProvider, cap_px: int):
    """Smallest font size whose capital-letter height reaches cap_px."""
    for size in range(20, 400):
        font = fonts.get(size)
        l, t, r, b = font.getbbox("H", anchor="ls")
        if -t >= cap_px:
            return font, size, -t
    raise RuntimeError("no font size reaches the requested cap height")


def strip_layout(spec: CategorySpec, fonts: FontProvider) -> StripLayout:
    key = (spec.name, fonts.info.sha256)
    if key in _layout_cache:
        return _layout_cache[key]
    w, _ = spec.canvas
    h = spec.strip_h
    strip = Image.new("RGB", (w, h), MAGENTA)
    d = ImageDraw.Draw(strip)
    for x in range(-h, w + h, 14):
        d.line([(x, h), (x + h, 0)], fill=(255, 255, 255), width=4)
    bar = int(w * 0.04)
    box = (bar, 4, w - bar, h - 4)
    d.rectangle(box, fill=STRIP_BG)
    font, size, cap0 = _cap_font(fonts, STRIP_CAP_PX - 2 * STROKE)
    cap = STRIP_CAP_PX
    track = 0.04 * size
    layers = []
    for text in spec.strip_lines:
        nat = sum(font.getlength(ch) for ch in text) + track * (len(text) - 1) + 2 * STROKE
        layers.append((text, nat))
    avail = (box[2] - box[0]) * 0.94
    squash = min(1.0, min(avail / nat for _, nat in layers))
    if squash < MIN_SQUASH:
        raise ValueError(f"{spec.name}: DEMO text needs squash {squash:.2f} < {MIN_SQUASH}; shorten the text or widen the plate")
    mask = Image.new("L", (w, h), 0)
    lines: list[LineInfo] = []
    for i, (text, nat) in enumerate(layers):
        base_y = STRIP_MARGIN_PX + STRIP_CAP_PX + i * (STRIP_CAP_PX + STRIP_LINE_GAP_PX)
        pad = 4
        layer_h = int(size * 1.4)
        layer = Image.new("L", (int(nat) + 2 * pad, layer_h), 0)
        ld = ImageDraw.Draw(layer)
        x = float(pad + STROKE)
        for ch in text:
            ld.text((x, int(size * 1.05)), ch, font=font, fill=255, anchor="ls", stroke_width=STROKE, stroke_fill=255)
            x += font.getlength(ch) + track
        sw = max(2, round(layer.width * squash))
        layer = layer.resize((sw, layer_h), Image.Resampling.LANCZOS)
        px = round((box[0] + box[2]) / 2 - sw / 2)
        py = base_y - int(size * 1.05)
        mask.paste(layer, (px, py), layer)
        band = np.asarray(mask)[base_y - cap - 2 : base_y + 2]
        ys, xs = np.where(band > 127)
        lines.append(LineInfo(text, (base_y - cap - 2 + int(ys.min()), base_y - cap - 2 + int(ys.max()) + 1), (int(xs.min()), int(xs.max()) + 1)))
    strip.paste((255, 255, 255), (0, 0), mask)
    out = StripLayout(strip, mask, box, tuple(lines), squash)
    _layout_cache[key] = out
    return out


def render_strip(spec: CategorySpec, fonts: FontProvider) -> Image.Image:
    return strip_layout(spec, fonts).image


def render_plate(spec: CategorySpec, ident: Identity, fonts: FontProvider) -> PlateRender:
    w, h = spec.canvas
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    r = 18
    d.rounded_rectangle((0, 0, w - 1, h - 1), radius=r, fill=spec.ink_rgb + (255,))
    d.rounded_rectangle((4, 4, w - 5, h - 5), radius=r - 3, fill=spec.body_rgb + (255,))
    # body panel (above the strip) with an inner ink border
    d.rectangle((4, 4, w - 5, spec.body_h), fill=spec.body_rgb + (255,))
    d.rounded_rectangle((12, 10, w - 13, spec.body_h - 6), radius=8, outline=spec.ink_rgb + (255,), width=3)
    x0, y0, x1, y1 = spec.ocr_box
    ink_boxes: list[tuple[float, float, float, float]] = []
    lines = ident.exact_text.split("\n")
    if spec.two_line:
        heights = [(y1 - y0) * 0.42, (y1 - y0) * 0.58]
        ys = [y0 + heights[0] / 2, y0 + heights[0] + heights[1] / 2]
    else:
        heights = [float(y1 - y0)]
        ys = [(y0 + y1) / 2]
    for line, lh, cy in zip(lines, heights, ys):
        font, size = _fit_font(fonts, line, (x1 - x0) * 0.92, lh * 0.95)
        ink_boxes.append(_draw_line(d, font, size, line, (x0 + x1) / 2, cy, spec.ink_rgb))
    # DEMO strip sits below the OCR region and is never part of the ground-truth text
    strip = render_strip(spec, fonts)
    img.paste(strip, (0, spec.body_h))
    # keep rounded outer corners over the strip
    mask = Image.new("L", (w, h), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, w - 1, h - 1), radius=r, fill=255)
    alpha = Image.composite(img.getchannel("A"), Image.new("L", (w, h), 0), mask)
    img.putalpha(alpha)
    return PlateRender(img, ink_boxes, spec)
