// Minimal SVG (rect/text/line/circle only) -> pptxgenjs editable-shape renderer.
// Built for the SOMGOV project's own generated infographic SVGs
// (01-system-design.svg, 02-features.svg, 04-problem-board.svg), which use
// only those four primitives with plain hex colors and no transforms.

function parseAttrs(attrStr) {
  const attrs = {};
  const re = /([\w:-]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(attrStr))) attrs[m[1]] = m[2];
  return attrs;
}

function parseSvg(svgText) {
  const rootMatch = svgText.match(/<svg\b[^>]*\bwidth="(\d+(?:\.\d+)?)"[^>]*\bheight="(\d+(?:\.\d+)?)"/);
  const width = rootMatch ? parseFloat(rootMatch[1]) : 1920;
  const height = rootMatch ? parseFloat(rootMatch[2]) : 1080;

  const elements = [];
  const voidRe = /<(rect|line|circle)\b([^>]*?)\/>/g;
  let m;
  while ((m = voidRe.exec(svgText))) {
    elements.push({ index: m.index, type: m[1], attrs: parseAttrs(m[2]) });
  }
  const textRe = /<text\b([^>]*)>([^<]*)<\/text>/g;
  while ((m = textRe.exec(svgText))) {
    elements.push({ index: m.index, type: "text", attrs: parseAttrs(m[1]), content: decodeEntities(m[2]) });
  }
  elements.sort((a, b) => a.index - b.index);
  return { width, height, elements };
}

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function hex(color) {
  if (!color || color === "none") return null;
  return color.replace("#", "").toUpperCase();
}

// Renders a parsed SVG (skipping the first `skip` elements, typically the
// background rect + the SVG's own title/subtitle, which the slide supplies
// itself) into `slide` as native, editable pptxgenjs shapes.
// area: {x, y, w} in inches. Height is derived from the SVG's own aspect ratio.
function renderSvg(slide, parsed, area, opts) {
  opts = opts || {};
  const headFont = opts.headFontFace || "Cambria";
  const bodyFont = opts.bodyFontFace || "Calibri";
  const scale = area.w / parsed.width;
  const skip = opts.skip || 0;
  const X = (px) => area.x + px * scale;
  const Y = (px) => area.y + px * scale;
  const PT = (px) => px * scale * 72; // px -> points, for stroke widths

  parsed.elements.slice(skip).forEach((el) => {
    const a = el.attrs;
    if (el.type === "rect") {
      const rx = parseFloat(a.rx || "0");
      const fillColor = hex(a.fill);
      const strokeColor = hex(a.stroke);
      const shapeOpts = {
        x: X(parseFloat(a.x)), y: Y(parseFloat(a.y)),
        w: parseFloat(a.width) * scale, h: parseFloat(a.height) * scale,
      };
      shapeOpts.fill = fillColor ? { color: fillColor } : { type: "none" };
      shapeOpts.line = strokeColor ? { color: strokeColor, width: Math.max(PT(parseFloat(a["stroke-width"] || "1")), 0.25) } : { type: "none" };
      if (rx > 0) shapeOpts.rectRadius = rx * scale;
      slide.addShape(rx > 0 ? "roundRect" : "rect", shapeOpts);
    } else if (el.type === "line") {
      const x1 = parseFloat(a.x1), y1 = parseFloat(a.y1), x2 = parseFloat(a.x2), y2 = parseFloat(a.y2);
      const x = Math.min(x1, x2), y = Math.min(y1, y2);
      const w = Math.abs(x2 - x1) || 0.01, h = Math.abs(y2 - y1) || 0.01;
      slide.addShape("line", {
        x: X(x), y: Y(y), w: w * scale, h: h * scale,
        flipH: x2 < x1, flipV: y2 < y1,
        line: { color: hex(a.stroke) || "999999", width: Math.max(PT(parseFloat(a["stroke-width"] || "1")), 0.5) },
      });
    } else if (el.type === "circle") {
      const cx = parseFloat(a.cx), cy = parseFloat(a.cy), r = parseFloat(a.r);
      const fillColor = hex(a.fill);
      slide.addShape("ellipse", {
        x: X(cx - r), y: Y(cy - r), w: 2 * r * scale, h: 2 * r * scale,
        fill: fillColor ? { color: fillColor } : { type: "none" },
        line: { type: "none" },
      });
    } else if (el.type === "text") {
      const x = parseFloat(a.x), y = parseFloat(a.y);
      const fontSizePx = parseFloat(a["font-size"] || "16");
      const weight = parseInt(a["font-weight"] || "400", 10);
      const isHead = (a["font-family"] || "").indexOf("Fraunces") !== -1;
      const anchor = a["text-anchor"] || "start";
      const fontSizePt = Math.max(fontSizePx * scale * 72, 6);
      const boxH = fontSizePx * 1.3 * scale;
      const boxTop = Y(y) - fontSizePx * 0.82 * scale;
      let boxX, boxW, align;
      if (anchor === "end") {
        boxX = area.x; boxW = X(x) - area.x; align = "right";
      } else if (anchor === "middle") {
        const halfW = 420 * scale;
        boxX = X(x) - halfW; boxW = 2 * halfW; align = "center";
      } else {
        boxX = X(x); boxW = (area.x + area.w) - boxX; align = "left";
      }
      slide.addText(el.content, {
        x: boxX, y: boxTop, w: Math.max(boxW, 0.3), h: Math.max(boxH, 0.1),
        fontSize: fontSizePt, bold: weight >= 600, color: hex(a.fill) || "000000",
        fontFace: isHead ? headFont : bodyFont,
        align, valign: "top", isTextBox: true, margin: 0,
      });
    }
  });
}

module.exports = { parseSvg, renderSvg };
