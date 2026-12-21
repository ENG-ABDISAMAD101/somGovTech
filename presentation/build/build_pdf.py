"""Builds SOMGOV_Presentation.pdf as a native PDF (no PowerPoint/LibreOffice
needed): same 16 slides, same content, as direct vector drawing via reportlab,
re-using the project's own SVGs for the problem board / features / system
design pages via svglib.
"""
import os
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib.utils import ImageReader
from svglib.svglib import svg2rlg
from reportlab.graphics import renderPDF

HERE = os.path.dirname(os.path.abspath(__file__))
FIGMA = os.path.join(HERE, "..", "figma")
SHOTS = os.path.join(FIGMA, "screenshots")
OUT = os.path.join(HERE, "..", "SOMGOV_Presentation.pdf")

FONT_DIR = "C:/Windows/Fonts"
pdfmetrics.registerFont(TTFont("CambriaB", os.path.join(FONT_DIR, "cambriab.ttf")))
pdfmetrics.registerFont(TTFont("CambriaBI", os.path.join(FONT_DIR, "cambriaz.ttf")))
pdfmetrics.registerFont(TTFont("Calibri", os.path.join(FONT_DIR, "calibri.ttf")))
pdfmetrics.registerFont(TTFont("CalibriB", os.path.join(FONT_DIR, "calibrib.ttf")))
pdfmetrics.registerFont(TTFont("CalibriI", os.path.join(FONT_DIR, "calibrii.ttf")))
pdfmetrics.registerFont(TTFont("CalibriBI", os.path.join(FONT_DIR, "calibriz.ttf")))

IN = 72.0
PAGE_W, PAGE_H = 13.333 * IN, 7.5 * IN

BG = "#0A0A0A"
CARD = "#141414"
CARD_BORDER = "#2E2E2E"
TEXT = "#F2F2F0"
MUTED = "#A3A3A3"
RED = "#E11D48"
GREEN = "#15803D"
AMBER = "#E0A530"
PIN = "#C9C9CC"
BLUE = "#4472C4"


def hx(c):
    c = c.lstrip("#")
    return (int(c[0:2], 16) / 255.0, int(c[2:4], 16) / 255.0, int(c[4:6], 16) / 255.0)


c = canvas.Canvas(OUT, pagesize=(PAGE_W, PAGE_H))


def new_page(bg=BG):
    c.setFillColorRGB(*hx(bg))
    c.rect(0, 0, PAGE_W, PAGE_H, fill=1, stroke=0)


def Y(y_in):
    """Top-origin inches -> reportlab bottom-origin points, for a y coordinate."""
    return PAGE_H - y_in * IN


def rect(x, y, w, h, fill=None, stroke=None, line_w=1.0, radius=0):
    x_pt, y_pt, w_pt, h_pt = x * IN, Y(y + h), w * IN, h * IN
    if fill:
        c.setFillColorRGB(*hx(fill))
    if stroke:
        c.setStrokeColorRGB(*hx(stroke))
        c.setLineWidth(line_w)
    if radius > 0:
        c.roundRect(x_pt, y_pt, w_pt, h_pt, radius * IN, fill=1 if fill else 0, stroke=1 if stroke else 0)
    else:
        c.rect(x_pt, y_pt, w_pt, h_pt, fill=1 if fill else 0, stroke=1 if stroke else 0)


def line(x1, y1, x2, y2, color=MUTED, width=1.0, dash=None):
    c.setStrokeColorRGB(*hx(color))
    c.setLineWidth(width)
    if dash:
        c.setDash(dash, 0)
    else:
        c.setDash([], 0)
    c.line(x1 * IN, Y(y1), x2 * IN, Y(y2))
    c.setDash([], 0)


def circle(cx, cy, r, fill=None, stroke=None, line_w=1.0):
    if fill:
        c.setFillColorRGB(*hx(fill))
    if stroke:
        c.setStrokeColorRGB(*hx(stroke))
        c.setLineWidth(line_w)
    c.circle(cx * IN, Y(cy), r * IN, fill=1 if fill else 0, stroke=1 if stroke else 0)


FONT_MAP = {
    ("head", False, False): "CambriaB", ("head", True, False): "CambriaB",
    ("head", False, True): "CambriaBI", ("head", True, True): "CambriaBI",
    ("body", False, False): "Calibri", ("body", True, False): "CalibriB",
    ("body", False, True): "CalibriI", ("body", True, True): "CalibriBI",
}


def text(s, x, y, size, color=TEXT, font="body", bold=False, italic=False, align="left",
         box_w=None, char_spacing=0):
    fname = FONT_MAP[(font, bold, italic)]
    xpt, ypt = x * IN, Y(y)
    if char_spacing and (align == "left" or not box_w):
        to = c.beginText(xpt, ypt)
        to.setFont(fname, size)
        to.setFillColorRGB(*hx(color))
        to.setCharSpace(char_spacing)
        to.textOut(s)
        to.setCharSpace(0)  # Tc is a persistent graphics-state op: reset it so it
        c.drawText(to)      # doesn't leak extra inter-character spacing into later text.
        return
    c.setFont(fname, size)
    c.setFillColorRGB(*hx(color))
    if align == "left" or not box_w:
        c.drawString(xpt, ypt, s)
    elif align == "right":
        c.drawRightString(x_pt_right(x, box_w), ypt, s)
    elif align == "center":
        c.drawCentredString((x + box_w / 2) * IN, ypt, s)


def x_pt_right(x, w):
    return (x + w) * IN


def wrap_text(s, x, y, size, max_w_in, color=TEXT, font="body", bold=False, italic=False,
              leading_mult=1.3, align="left"):
    fname = FONT_MAP[(font, bold, italic)]
    c.setFont(fname, size)
    words = s.split(" ")
    lines_out, cur = [], ""
    for w in words:
        trial = (cur + " " + w).strip()
        if pdfmetrics.stringWidth(trial, fname, size) <= max_w_in * IN:
            cur = trial
        else:
            if cur:
                lines_out.append(cur)
            cur = w
    if cur:
        lines_out.append(cur)
    leading = size * leading_mult / 72.0
    for i, ln in enumerate(lines_out):
        text(ln, x, y + i * leading, size, color, font, bold, italic, align=align, box_w=max_w_in)
    return len(lines_out) * leading


def footer(label):
    text(label, 0.5, 7.32, 10, MUTED, "body")
    text("SOMGOV", 11.5 + 1.3, 7.32, 10, MUTED, "body", align="right", box_w=1.3)


def page_title(kicker, title):
    text(kicker.upper(), 0.6, 0.72, 13, RED, "body", bold=True, char_spacing=1.2)
    text(title, 0.6, 1.2, 32, TEXT, "head", bold=True)


def pinned_card(x, y, w, h, title=None, body=None, tag=None, border=CARD_BORDER, fill=CARD, pin=True,
                title_color=TEXT, body_color=GREEN):
    rect(x, y, w, h, fill=fill, stroke=border, line_w=1, radius=0.07)
    if pin:
        circle(x + w / 2, y - 0.02, 0.07, fill=PIN, stroke="#6B6B70", line_w=0.5)
    cy = y + 0.33
    if tag:
        text(tag.upper(), x + 0.22, cy, 10.5, AMBER, "body", bold=True, italic=True, char_spacing=0.6)
        cy += 0.3
    if title:
        used = wrap_text(title, x + 0.22, cy + 0.14, 14.5, w - 0.44, title_color, "head", bold=True)
        cy += max(used, 0.3) + 0.08
    if body:
        wrap_text(body, x + 0.22, cy + 0.12, 11, w - 0.44, body_color, "body", bold=True, leading_mult=1.25)


def status_chip(x, y, w, label, color):
    rect(x, y, w, 0.28, stroke=color, line_w=1, radius=0.14)
    text(label.upper(), x, y + 0.19, 9.5, color, "body", bold=True, align="center", box_w=w, char_spacing=0.5)


def real_screenshot(x, y, w, h, img_path, label=None):
    rect(x, y, w, h, fill=CARD, stroke=CARD_BORDER, line_w=1, radius=0.06)
    pad = 0.1
    img = ImageReader(img_path)
    iw, ih = img.getSize()
    box_w, box_h = (w - 2 * pad) * IN, (h - 2 * pad) * IN
    scale = min(box_w / iw, box_h / ih)
    dw, dh = iw * scale, ih * scale
    dx = (x + pad) * IN + (box_w - dw) / 2
    dy = Y(y + h - pad) + (box_h - dh) / 2
    c.drawImage(img, dx, dy, width=dw, height=dh, mask="auto")
    if label:
        # Caption sits BELOW the framed card, never over the image itself.
        text(label, x, y + h + 0.2, 9.5, MUTED, "body", italic=True)


def svg_area(top, bottom):
    h = bottom - top
    w = h * (1920 / 1080)
    x = (13.333 - w) / 2
    return x, top, w, h


def embed_svg(svg_path, top, bottom):
    x, y, w, h = svg_area(top, bottom)
    drawing = svg2rlg(svg_path)
    scale = w / (drawing.width / 72.0 if drawing.width > 50 else drawing.width)
    # drawing.width/height from svglib are in points already (1 unit = 1px treated as pt)
    scale = (w * IN) / drawing.width
    drawing.width *= scale
    drawing.height *= scale
    drawing.scale(scale, scale)
    renderPDF.draw(drawing, c, x * IN, Y(y + h))


def pin_corners():
    for px, py in [(0.6, 0.5), (12.5, 0.5), (0.6, 7.0), (12.5, 7.0)]:
        circle(px, py, 0.06, fill=PIN, stroke="#6B6B70", line_w=0.5)


# ===================================================================
# SLIDE 1 — TITLE
# ===================================================================
new_page()
pin_corners()
text("SOMGOV", 0.9, 3.35, 64, TEXT, "head", bold=True)
line(0.95, 3.85, 4.55, 3.85, RED, 2)
text("One Government. One Intelligent Platform.", 0.9, 4.18, 19, MUTED, "body", italic=True)
wrap_text("A connected platform for Mogadishu — vehicles & tax, traffic, cameras, checkpoints, government documents and a Somali/English assistant.",
          0.9, 4.75, 13, 9.8, MUTED, "body")
text("Qaran", 0.9, 6.55, 14, TEXT, "body", bold=True)
text("Briefing for Government / Ministry Stakeholders", 0.9, 6.9, 11, MUTED, "body")

# ===================================================================
# SLIDE 2 — THE NEED (static video poster — PDF can't embed playback)
# ===================================================================
c.showPage()
new_page()
page_title("Part 1 — The Investigation", "The Need")
wrap_text("Mogadishu's government systems exist — but they do not talk to each other. Vehicle records sit in one "
          "place, traffic moves unseen, checkpoints work from memory, cameras record without context, laws are "
          "hard to find, and no one holds a single view across departments.",
          0.6, 2.2, 14.5, 5.9, TEXT, "body", leading_mult=1.35)
text("Six separate problems. One shared cause:", 0.6, 4.75, 15.5, RED, "head", bold=True, italic=True)
text("no connected platform.", 0.6, 5.08, 15.5, RED, "head", bold=True, italic=True)
text("WATCH — THE PROBLEM, FIELD-RECORDED", 0.6, 5.9, 10.5, AMBER, "body", bold=True, char_spacing=0.8)
wrap_text("A short recorded walkthrough of the problem on the ground in Mogadishu. Playable video is in the "
          "interactive PPTX (SOMGOV_Presentation.pptx) or the source MP4 file — a PDF page can't play video.",
          0.6, 6.2, 11.5, 5.9, MUTED, "body", italic=True)

vx, vy, vw, vh = 6.85, 1.9, 5.9, 3.3
rect(vx - 0.08, vy - 0.08, vw + 0.16, vh + 0.16, fill=CARD, stroke=CARD_BORDER, line_w=1, radius=0.08)
# play-button glyph
tri_cx, tri_cy = vx + vw / 2, vy + vh / 2
c.setFillColorRGB(*hx("#2E2E2E"))
circle(tri_cx, tri_cy, 0.55, fill="#1C1C1C", stroke=CARD_BORDER, line_w=1)
p = c.beginPath()
p.moveTo((tri_cx - 0.18) * IN, Y(tri_cy - 0.26))
p.lineTo((tri_cx - 0.18) * IN, Y(tri_cy + 0.26))
p.lineTo((tri_cx + 0.3) * IN, Y(tri_cy))
p.close()
c.setFillColorRGB(*hx(TEXT))
c.drawPath(p, fill=1, stroke=0)
status_chip(vx + 0.15, vy + 0.15, 1.5, "RECORDED", RED)
text("Field demo — recorded walkthrough of the problem", vx, vy + vh + 0.3, 10.5, MUTED, "body", italic=True)
footer("The Need — Why Mogadishu needs one connected platform")

# ===================================================================
# SLIDE 3 — THE FULL BOARD
# ===================================================================
c.showPage()
new_page()
page_title("Part 1 — The Investigation", "The Full Board")
embed_svg(os.path.join(FIGMA, "04-problem-board.svg"), 1.75, 6.95)
footer("The Full Board — six problems, one connected cause")

# ===================================================================
# SLIDES 4-6 — CLUSTERS
# ===================================================================
def cluster_slide(pair_label, left, right):
    global c
    c.showPage()
    new_page()
    page_title("Part 1 — The Investigation", pair_label)
    for i, p in enumerate([left, right]):
        x = 0.6 + i * 6.215
        w = 5.915
        pinned_card(x, 1.85, w, 0.85, title=p["title"], border=RED, pin=True)
        rows = [("Who's affected", p["who"]), ("What goes wrong", p["wrong"]),
                ("What it causes", p["causes"]), ("Feature that solves it", p["feature"])]
        ry = 2.95
        for label, txt_ in rows:
            text(label.upper(), x, ry, 10, AMBER, "body", bold=True, italic=True, char_spacing=0.6)
            is_feature = label.startswith("Feature")
            used = wrap_text(txt_, x, ry + 0.26, 12, w, GREEN if is_feature else TEXT, "body",
                              bold=is_feature, leading_mult=1.2)
            ry += 0.26 + used + 0.18
    line(6.665, 1.7, 6.665, 6.9, CARD_BORDER, 1, dash=[4, 3])
    footer(pair_label)


cluster_slide("Cluster: Records & Movement",
    {"title": "a. Scattered records", "who": "Tax officers, vehicle owners, checkpoint staff.",
     "wrong": "Vehicle and tax details are hard to check — registration, ownership and tax status live in separate, unlinked records.",
     "causes": "Slow verification, disputes over tax status, and no quick way to confirm a vehicle at a checkpoint.",
     "feature": "Answered by: Vehicles and tax — single registry, owners and tax status in one place."},
    {"title": "b. Unseen traffic jams", "who": "Commuters, traffic police, emergency services.",
     "wrong": "People set off without knowing — no one can see congestion building before they're stuck in it.",
     "causes": "Lost time, poor routing decisions, and no early warning for officials.",
     "feature": "Answered by: Public 3D map — live jam levels, routing and alerts (SIMULATED data today)."})

cluster_slide("Cluster: Enforcement in the Field",
    {"title": "c. Manual checkpoints", "who": "Checkpoint officers, drivers.",
     "wrong": "Each vehicle is checked by hand — officers search plates and tax status manually, with no shared system.",
     "causes": "Slow checks, inconsistent enforcement, missed tax-due vehicles.",
     "feature": "Answered by: Checkpoints, plate reading — plate search, camera capture, tax-due alerts."},
    {"title": "d. Disconnected cameras", "who": "Traffic and security officers, CCTV operators.",
     "wrong": "Footage is not linked to records — footage exists across many cameras with no link to vehicle or case files.",
     "causes": "Evidence is hard to find; detections are never tied back to a registry.",
     "feature": "Answered by: Camera Vision, live camera — detection linked to records, officer-reviewed."})

cluster_slide("Cluster: Information & Oversight",
    {"title": "e. Hard-to-find information", "who": "Citizens, ministry front-desk staff.",
     "wrong": "Laws and services are unclear — documents are scattered across offices and formats.",
     "causes": "Repeated office visits, confusion, and reliance on word of mouth.",
     "feature": "Answered by: Documents, WhatsApp — AI answers grounded in official documents, with citations."},
    {"title": "f. No single audit trail", "who": "Ministries, oversight bodies, department heads.",
     "wrong": "Actions are hard to trace — each department sees only its own slice, with no shared record of who did what.",
     "causes": "No accountability trail, duplicated effort, no way to measure the whole system.",
     "feature": "Answered by: Roles and audit log — one overview, role-based access, full audit trail."})

# ===================================================================
# SLIDE 7 — THE BOARD, SOLVED
# ===================================================================
c.showPage()
new_page()
page_title("Part 1 — The Investigation", "The Board, Solved")
items = [
    ("a. Scattered records", "Answered by: Vehicles and tax", GREEN),
    ("b. Unseen traffic jams", "Answered by: Public 3D map — SIMULATED today; real data is a next step", AMBER),
    ("c. Manual checkpoints", "Answered by: Checkpoints, plate reading", GREEN),
    ("d. Disconnected cameras", "Answered by: Camera Vision, live camera", GREEN),
    ("e. Hard-to-find information", "Answered by: Documents, WhatsApp", GREEN),
    ("f. No single audit trail", "Answered by: Roles and audit log", GREEN),
]
cardW, cardH, gapX, gapY = 3.72, 1.95, 0.35, 0.45
startX, startY = 0.71, 2.05
centers = []
for i, (title, feature, color) in enumerate(items):
    col, row = i % 3, i // 3
    x = startX + col * (cardW + gapX)
    y = startY + row * (cardH + gapY)
    centers.append((x + cardW / 2, y + cardH / 2, color))
    pinned_card(x, y, cardW, cardH, title=title, body=feature, border=color, body_color=color)
pairs = [(0, 3, GREEN), (1, 2, AMBER), (2, 5, GREEN), (0, 4, GREEN), (4, 5, GREEN), (1, 5, AMBER)]
for a, b, color in pairs:
    dash = [5, 3] if color == AMBER else None
    line(centers[a][0], centers[a][1], centers[b][0], centers[b][1], color, 1.75, dash=dash)
footer("The Board, Solved — each problem linked to the SOMGOV feature that answers it")

# ===================================================================
# SLIDE 8 — FEATURES OVERVIEW
# ===================================================================
c.showPage()
new_page()
page_title("Part 2 — The Platform", "Twelve Parts of One Platform")
embed_svg(os.path.join(FIGMA, "02-features.svg"), 1.75, 6.95)
footer("Features Overview — a camera detection does not establish a violation")

# ===================================================================
# SLIDE 9 — HOW IT WORKS / SYSTEM DESIGN
# ===================================================================
c.showPage()
new_page()
page_title("Part 2 — The Platform", "How It Works")
embed_svg(os.path.join(FIGMA, "01-system-design.svg"), 1.75, 6.95)
footer("System Design — Next.js, Fastify/TypeScript, MongoDB Atlas, Python vision, MapLibre")

# ===================================================================
# SLIDE 10 — PUBLIC VIEW & COMMAND DASHBOARD
# ===================================================================
c.showPage()
new_page()
page_title("Part 2 — The Platform", "Public View & Command Dashboard")
real_screenshot(0.6, 1.85, 7.15, 2.85, os.path.join(SHOTS, "public_3d_traffic_map_simulated_traffic_data.jpeg"),
                "Public 3D map — live screenshot (jam levels are SIMULATED, labeled in-app)")
real_screenshot(0.6, 5.1, 7.15, 1.5, os.path.join(SHOTS, "command_dashboard.jpeg"), "Command dashboard — live screenshot")
bullets = [
    "Public home page: a 3D map of Mogadishu with jam levels in green, yellow, orange and red, the visitor's own location, directions and alerts.",
    "Command dashboard (internal): one overview of vehicles, detections, cameras, incidents, checkpoints, documents and users.",
]
by = 2.0
for b in bullets:
    circle(8.14, by + 0.1, 0.045, fill=RED)
    used = wrap_text(b, 8.35, by, 13, 4.4, TEXT, "body", leading_mult=1.2)
    by += max(used, 0.5) + 0.3
text("Solves problems b, f", 8.35, 6.55, 11.5, GREEN, "body", bold=True, italic=True)
footer("Public View & Command Dashboard — real screenshots from the running app")

# ===================================================================
# SLIDE 11 — CHECKPOINTS & CAMERA VISION
# ===================================================================
c.showPage()
new_page()
page_title("Part 2 — The Platform", "Checkpoints & Camera Vision")
real_screenshot(0.6, 1.85, 5.95, 4.55, os.path.join(SHOTS, "checkpoint_desk.jpeg"),
                "Checkpoint desk — live screenshot (plate & name redacted for this deck)")
real_screenshot(6.75, 1.85, 5.95, 4.55, os.path.join(SHOTS, "camera_vision_recorded_video.jpeg"),
                "Camera Vision — live screenshot")
status_chip(0.75, 1.55, 2.3, "Checkpoints: live app", GREEN)
status_chip(6.9, 1.55, 2.3, "Camera Vision: RECORDED", BLUE)
footer("Checkpoints & Camera Vision — plate search, tax-due alerts, recorded detection; officer-reviewed before any violation")

# ===================================================================
# SLIDE 12 — VEHICLES & TAX, LIVE CAMERA & CCTV REGISTRY (text-only)
# ===================================================================
c.showPage()
new_page()
page_title("Part 2 — The Platform", "Vehicles & Tax, Live Camera & CCTV Registry")
cards12 = [
    ("Vehicles & Tax", "Vehicle registry, owners, and tax status — tax status and licence status are kept separate.", "a"),
    ("Live Camera", "Reads number plates in real time and checks them against the registry. Labeled LIVE, distinct from recorded uploads.", "c, d"),
    ("CCTV Registry", "Every camera, its district, location and online status.", "d"),
]
w12, gap12, startX12, y12, h12 = 3.843, 0.3, 0.6, 2.0, 4.4
for i, (title, body, tag) in enumerate(cards12):
    x = startX12 + i * (w12 + gap12)
    pinned_card(x, y12, w12, h12, title=title, body=body, tag=f"solves problem {tag}", border=GREEN)
wrap_text("Screens for these three are still in build — screenshots will be added once the UI is ready; nothing here is a finished claim.",
          0.6, 6.65, 10.5, 12.1, AMBER, "body", italic=True)
footer("Vehicles & Tax, Live Camera & CCTV Registry")

# ===================================================================
# SLIDE 13 — DOCUMENTS, WHATSAPP ASSISTANT & USERS/AUDIT
# ===================================================================
c.showPage()
new_page()
page_title("Part 2 — The Platform", "Documents, Assistant & Access Control")
real_screenshot(0.6, 1.85, 6.6, 4.55, os.path.join(SHOTS, "documents.jpeg"), "Documents & Ministries — live screenshot")
cards13 = [
    ("WhatsApp Assistant", "Somali/English questions, and tax-due reminders sent to vehicle owners.", "e"),
    ("Users, Roles & Audit Log", "Each role sees only what it may; every action is logged.", "f"),
]
w13, y13, h13, gap13, startX13 = 4.95, 1.85, 2.38, 0.19, 7.5
for i, (title, body, tag) in enumerate(cards13):
    y2 = y13 + i * (h13 + gap13)
    pinned_card(startX13, y2, w13, h13, title=title, body=body, tag=f"solves problem {tag}", border=GREEN)
footer("Documents, Assistant & Access Control")

# ===================================================================
# SLIDE 14 — WHAT'S REAL TODAY VS. SIMULATED
# ===================================================================
c.showPage()
new_page()
page_title("Part 2 — The Platform", "What's Real Today vs. Simulated")
cols = [
    ("REAL TODAY — shown live in this deck", GREEN, [
        "Public 3D map, command dashboard",
        "Checkpoint desk: plate search & tax-due alerts",
        "Camera Vision: recorded-footage detection & tracking",
        "Documents & Ministries: AI answers with citations",
    ]),
    ("REAL TODAY — not yet screenshotted", BLUE, [
        "Vehicle & tax registry and lookups",
        "Live camera plate reading against the registry",
        "CCTV registry; roles, permissions & audit logging",
    ]),
    ("SIMULATED / NEXT STEP", AMBER, [
        "Public map jam levels (green/yellow/orange/red)",
        "[ADD FIGURE + SOURCE] — any adoption or usage numbers",
        "Real-time traffic data integration",
        "Pilot deployment with a named department [ADD PARTNER + SOURCE]",
    ]),
]
w14, gap14, startX14, y14 = 3.85, 0.25, 0.6, 1.95
for i, (label, color, col_items) in enumerate(cols):
    x = startX14 + i * (w14 + gap14)
    rect(x, y14, w14, 4.6, fill=CARD, stroke=color, line_w=1.25, radius=0.07)
    used = wrap_text(label, x + 0.25, y14 + 0.4, 12.5, w14 - 0.5, color, "body", bold=True)
    iy = y14 + 0.4 + used + 0.2
    for it in col_items:
        used2 = wrap_text("– " + it, x + 0.25, iy, 11, w14 - 0.5, TEXT, "body", leading_mult=1.2)
        iy += used2 + 0.12
footer("What's Real Today vs. Simulated — no invented numbers or partners")

# ===================================================================
# SLIDE 15 — NEXT STEPS
# ===================================================================
c.showPage()
new_page()
page_title("Closing", "Next Steps")
steps = [
    ("1", "Confirm a pilot department & district", "[ADD PARTNER + SOURCE] for the first checkpoint or camera rollout."),
    ("2", "Connect a real traffic data source", "Replace simulated jam levels with a live feed or partner data."),
    ("3", "Run a controlled officer review cycle", "Validate the detection -> officer review -> violation workflow end to end."),
    ("4", "Security & data-governance review", "Confirm role access, audit logging and data handling meet government requirements."),
]
w15, gap15, startX15, y15, h15 = 2.845, 0.25, 0.6, 2.1, 3.9
for i, (num, title, body) in enumerate(steps):
    x = startX15 + i * (w15 + gap15)
    circle(x + w15 / 2, y15 - 0.33, 0.28, fill="#000000", stroke=GREEN, line_w=1.5)
    text(num, x + w15 / 2, y15 - 0.23, 20, GREEN, "head", bold=True, align="center", box_w=0.01)
    pinned_card(x, y15 + 0.4, w15, h15 - 0.4, title=title, body=body, border=CARD_BORDER, pin=False,
                title_color=TEXT, body_color=TEXT)
footer("Next Steps")

# ===================================================================
# SLIDE 16 — CLOSING
# ===================================================================
c.showPage()
new_page()
pin_corners()
text("One Government.", 0.9, 3.1, 40, TEXT, "head", bold=True)
text("One Intelligent Platform.", 0.9, 3.55, 40, TEXT, "head", bold=True)
line(0.95, 4.35, 4.55, 4.35, GREEN, 2)
text("SOMGOV — Qaran", 0.9, 4.75, 15, TEXT, "body", bold=True)
text("Questions & discussion", 0.9, 5.15, 13, MUTED, "body", italic=True)

c.showPage()
c.save()
print("Wrote", os.path.abspath(OUT))
