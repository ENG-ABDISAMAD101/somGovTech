const pptxgen = require("pptxgenjs");
const path = require("path");
const fs = require("fs");
const { parseSvg, renderSvg } = require("./svg2pptx.js");

const FIGMA = path.join(__dirname, "..", "figma");
const SHOTS = path.join(FIGMA, "screenshots");

// ---------- THEME ----------
const THEME = {
  name: "SOMGOV Board",
  headFontFace: "Cambria",
  bodyFontFace: "Calibri",
  colors: {
    dk1: "F2F2F0", lt1: "0A0A0A", dk2: "141414", lt2: "FFFFFF",
    accent1: "E11D48", accent2: "15803D", accent3: "E0A530",
    accent4: "8A8A90", accent5: "4472C4", accent6: "70AD47",
    hlink: "4472C4", folHlink: "4472C4",
  },
};

const BG = THEME.colors.lt1;      // 0A0A0A
const CARD = THEME.colors.dk2;    // 141414
const CARD_BORDER = "2E2E2E";
const TEXT = THEME.colors.dk1;    // F2F2F0
const MUTED = "A3A3A3";
const RED = THEME.colors.accent1;   // E11D48
const GREEN = THEME.colors.accent2; // 15803D
const AMBER = THEME.colors.accent3; // E0A530
const PIN = "C9C9CC";

const pres = new pptxgen();
pres.layout = "LAYOUT_WIDE";
pres.author = "SOMGOV";
pres.company = "SOMGOV";
pres.title = "SOMGOV - One Government. One Intelligent Platform.";

// ---------- HELPERS ----------
function bgSlide(bgColor) {
  const s = pres.addSlide();
  s.background = { color: bgColor };
  return s;
}

function footer(slide, label) {
  slide.addText(label, {
    x: 0.5, y: 7.12, w: 8, h: 0.3, fontSize: 10, color: MUTED,
    fontFace: THEME.bodyFontFace, isTextBox: true, margin: 0,
  });
  slide.addText("SOMGOV", {
    x: 11.5, y: 7.12, w: 1.3, h: 0.3, fontSize: 10, color: MUTED,
    fontFace: THEME.bodyFontFace, align: "right", isTextBox: true, margin: 0,
  });
}

function pageTitle(slide, kicker, title) {
  slide.addText(kicker.toUpperCase(), {
    x: 0.6, y: 0.42, w: 10, h: 0.35, fontSize: 13, color: RED,
    fontFace: THEME.bodyFontFace, charSpacing: 2, bold: true, isTextBox: true, margin: 0,
  });
  slide.addText(title, {
    x: 0.6, y: 0.74, w: 12.1, h: 0.8, fontSize: 32, color: TEXT,
    fontFace: THEME.headFontFace, bold: true, isTextBox: true, margin: 0,
  });
}

function pinnedCard(slide, opts) {
  const { x, y, w, h, tag, title, body, borderColor = CARD_BORDER, fill = CARD, pin = true, pinColor = PIN, titleColor = TEXT } = opts;
  slide.addShape("roundRect", {
    x, y, w, h, rectRadius: 0.07,
    fill: { color: fill },
    line: { color: borderColor, width: 1 },
    shadow: { type: "outer", color: "000000", opacity: 0.4, blur: 6, offset: 3, angle: 90 },
  });
  if (pin) {
    slide.addShape("ellipse", {
      x: x + w / 2 - 0.07, y: y - 0.09, w: 0.14, h: 0.14,
      fill: { color: pinColor }, line: { color: "6B6B70", width: 0.5 },
    });
  }
  let cy = y + 0.18;
  if (tag) {
    slide.addText(tag.toUpperCase(), {
      x: x + 0.22, y: cy, w: w - 0.44, h: 0.26, fontSize: 10.5, color: AMBER,
      fontFace: THEME.bodyFontFace, italic: true, bold: true, charSpacing: 1,
      isTextBox: true, margin: 0,
    });
    cy += 0.3;
  }
  if (title) {
    slide.addText(title, {
      x: x + 0.22, y: cy, w: w - 0.44, h: 0.5, fontSize: 14.5, color: titleColor,
      fontFace: THEME.headFontFace, bold: true, isTextBox: true, margin: 0, valign: "top",
    });
    cy += 0.46;
  }
  if (body) {
    slide.addText(body, {
      x: x + 0.22, y: cy, w: w - 0.44, h: y + h - cy - 0.15, fontSize: 11, color: GREEN,
      fontFace: THEME.bodyFontFace, bold: true, isTextBox: true, margin: 0, valign: "top", lineSpacingMultiple: 1.08,
    });
  }
}

function string(slide, x1, y1, x2, y2, color, dash) {
  const x = Math.min(x1, x2), y = Math.min(y1, y2);
  const w = Math.abs(x2 - x1) || 0.01, h = Math.abs(y2 - y1) || 0.01;
  slide.addShape("line", {
    x, y, w, h, flipH: x2 < x1, flipV: y2 < y1,
    line: { color, width: 1.75, dashType: dash || "solid" },
  });
}

function statusChip(slide, x, y, w, label, color) {
  slide.addShape("roundRect", { x, y, w, h: 0.28, rectRadius: 0.5, fill: { type: "none" }, line: { color, width: 1 } });
  slide.addText(label.toUpperCase(), {
    x, y, w, h: 0.28, fontSize: 9.5, color, bold: true, charSpacing: 1,
    fontFace: THEME.bodyFontFace, align: "center", valign: "middle", isTextBox: true, margin: 0,
  });
}

// Real, privacy-reviewed app screenshot inset into a framed card.
function realScreenshot(slide, x, y, w, h, imgPath, label) {
  slide.addShape("roundRect", {
    x, y, w, h, rectRadius: 0.06, fill: { color: CARD }, line: { color: CARD_BORDER, width: 1 },
  });
  const pad = 0.1;
  slide.addImage({
    path: imgPath, x: x + pad, y: y + pad, w: w - 2 * pad, h: h - 2 * pad,
    sizing: { type: "contain", w: w - 2 * pad, h: h - 2 * pad },
  });
  if (label) {
    slide.addText(label, {
      x: x + pad, y: y + h - 0.32, w: w - 2 * pad, h: 0.26, fontSize: 9.5, color: MUTED, italic: true,
      fontFace: THEME.bodyFontFace, isTextBox: true, margin: 0,
    });
  }
}

// Centers a 16:9-ish SVG infographic inside a vertical band, by height.
function svgArea(areaTop, areaBottom) {
  const h = areaBottom - areaTop;
  const w = h * (1920 / 1080);
  const x = (13.33 - w) / 2;
  return { x, y: areaTop, w };
}

// ===================================================================
// Pre-parse the project's own SVG infographics
// ===================================================================
const problemBoardSvg = parseSvg(fs.readFileSync(path.join(FIGMA, "04-problem-board.svg"), "utf8"));
const featuresSvg = parseSvg(fs.readFileSync(path.join(FIGMA, "02-features.svg"), "utf8"));
const systemDesignSvg = parseSvg(fs.readFileSync(path.join(FIGMA, "01-system-design.svg"), "utf8"));

const VIDEO_PATH = path.join(FIGMA, "WhatsApp Video 2026-12-21 at 6.40.08 PM.mp4");

// ===================================================================
// SLIDE 1 — TITLE
// ===================================================================
{
  const s = bgSlide(BG);
  [[0.6, 0.5], [12.5, 0.5], [0.6, 7.0], [12.5, 7.0]].forEach(([px, py]) => {
    s.addShape("ellipse", { x: px, y: py, w: 0.12, h: 0.12, fill: { color: PIN }, line: { color: "6B6B70", width: 0.5 } });
  });
  s.addText("SOMGOV", {
    x: 0.9, y: 2.55, w: 11.5, h: 1.3, fontSize: 64, color: TEXT, bold: true,
    fontFace: THEME.headFontFace, isTextBox: true, margin: 0,
  });
  s.addShape("line", { x: 0.95, y: 3.85, w: 3.6, h: 0, line: { color: RED, width: 2 } });
  s.addText("One Government. One Intelligent Platform.", {
    x: 0.9, y: 3.98, w: 11, h: 0.5, fontSize: 19, color: MUTED, italic: true,
    fontFace: THEME.bodyFontFace, isTextBox: true, margin: 0,
  });
  s.addText("A connected platform for Mogadishu — vehicles & tax, traffic, cameras, checkpoints, government documents and a Somali/English assistant.", {
    x: 0.9, y: 4.65, w: 9.8, h: 0.6, fontSize: 13, color: MUTED,
    fontFace: THEME.bodyFontFace, isTextBox: true, margin: 0,
  });
  s.addText("Qaran", {
    x: 0.9, y: 6.55, w: 6, h: 0.4, fontSize: 14, color: TEXT, bold: true,
    fontFace: THEME.bodyFontFace, isTextBox: true, margin: 0,
  });
  s.addText("Briefing for Government / Ministry Stakeholders", {
    x: 0.9, y: 6.9, w: 8, h: 0.3, fontSize: 11, color: MUTED,
    fontFace: THEME.bodyFontFace, isTextBox: true, margin: 0,
  });
  s.addNotes(
    "Thank you for the time today. SOMGOV is a proposal for one connected government platform for Mogadishu: vehicles and tax, traffic, cameras, checkpoints, government documents, and a Somali/English assistant, under one tagline — One Government, One Intelligent Platform. In the next few minutes I'll walk through the problem as a single connected picture, then show how each piece of SOMGOV answers one part of it, and close with what's real today versus simulated, and the next steps."
  );
}

// ===================================================================
// SLIDE 2 — THE NEED (with embedded demo video)
// ===================================================================
{
  const s = bgSlide(BG);
  pageTitle(s, "Part 1 — The Investigation", "The Need");
  s.addText(
    "Mogadishu's government systems exist — but they do not talk to each other. Vehicle records sit in one place, traffic moves unseen, checkpoints work from memory, cameras record without context, laws are hard to find, and no one holds a single view across departments.",
    { x: 0.6, y: 1.9, w: 5.9, h: 2.5, fontSize: 14.5, color: TEXT, fontFace: THEME.bodyFontFace, isTextBox: true, margin: 0, lineSpacingMultiple: 1.28 }
  );
  s.addText(
    "Six separate problems. One shared cause: no connected platform.",
    { x: 0.6, y: 4.55, w: 5.9, h: 0.9, fontSize: 15.5, color: RED, bold: true, italic: true, fontFace: THEME.headFontFace, isTextBox: true, margin: 0 }
  );
  s.addText("WATCH — THE PROBLEM, FIELD-RECORDED", {
    x: 0.6, y: 5.75, w: 5.9, h: 0.3, fontSize: 10.5, color: AMBER, bold: true, charSpacing: 1.5,
    fontFace: THEME.bodyFontFace, isTextBox: true, margin: 0,
  });
  s.addText("A short recorded walkthrough of the problem on the ground in Mogadishu.", {
    x: 0.6, y: 6.05, w: 5.9, h: 0.4, fontSize: 11.5, color: MUTED, italic: true,
    fontFace: THEME.bodyFontFace, isTextBox: true, margin: 0,
  });

  const vx = 6.85, vy = 1.9, vw = 5.9, vh = 3.3;
  s.addShape("roundRect", { x: vx - 0.08, y: vy - 0.08, w: vw + 0.16, h: vh + 0.16, rectRadius: 0.08, fill: { color: CARD }, line: { color: CARD_BORDER, width: 1 } });
  s.addMedia({ type: "video", path: VIDEO_PATH, x: vx, y: vy, w: vw, h: vh });
  s.addText("RECORDED", {
    x: vx + 0.15, y: vy + 0.15, w: 1.5, h: 0.28, fontSize: 9.5, color: "FFFFFF", bold: true, charSpacing: 1,
    fill: { color: "000000", transparency: 25 }, align: "center", valign: "middle",
    fontFace: THEME.bodyFontFace, isTextBox: true, margin: 0,
  });
  s.addText("Field demo — recorded walkthrough of the problem", {
    x: vx, y: vy + vh + 0.14, w: vw, h: 0.3, fontSize: 10.5, color: MUTED, italic: true,
    fontFace: THEME.bodyFontFace, isTextBox: true, margin: 0,
  });

  footer(s, "The Need — Why Mogadishu needs one connected platform");
  s.addNotes(
    "Before showing SOMGOV, I want to show the problem as officials actually experience it. This short recorded video walks through the problem on the ground — please play it now. These aren't six unrelated complaints — they are one investigation board, which we'll open next. Every pin on that board traces back to the same root cause: Mogadishu has no single connected government platform."
  );
}

// ===================================================================
// SLIDE 3 — THE FULL BOARD (rendered from the project's own problem-board.svg)
// ===================================================================
{
  const s = bgSlide(BG);
  pageTitle(s, "Part 1 — The Investigation", "The Full Board");
  const area = svgArea(1.75, 6.95);
  renderSvg(s, problemBoardSvg, area, { skip: 3, headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace });
  footer(s, "The Full Board — six problems, one connected cause");
  s.addNotes(
    "This is the whole board, built the same way across the deck and the Figma file. Six pinned problems, strung together, because each one makes the others worse: scattered vehicle records slow down checkpoints, disconnected cameras can't confirm what a checkpoint already suspects, and with no audit trail no one owns the gap. We'll zoom into each pair now."
  );
}

// ===================================================================
// SLIDES 4-6 — CLUSTERS (two problems each)
// ===================================================================
function clusterSlide(pairLabel, left, right) {
  const s = bgSlide(BG);
  pageTitle(s, "Part 1 — The Investigation", pairLabel);
  [left, right].forEach((p, i) => {
    const x = 0.6 + i * 6.215;
    const w = 5.915;
    pinnedCard(s, { x, y: 1.85, w, h: 0.85, tag: null, title: p.title, body: null, borderColor: RED });
    const rows = [
      ["Who's affected", p.who],
      ["What goes wrong", p.wrong],
      ["What it causes", p.causes],
      ["Feature that solves it", p.feature],
    ];
    let ry = 2.85;
    rows.forEach(([label, text], ri) => {
      s.addText(label.toUpperCase(), {
        x, y: ry, w, h: 0.25, fontSize: 10, color: AMBER, bold: true, italic: true, charSpacing: 1,
        fontFace: THEME.bodyFontFace, isTextBox: true, margin: 0,
      });
      s.addText(text, {
        x, y: ry + 0.26, w, h: 0.62, fontSize: 12, color: ri === 3 ? GREEN : TEXT, bold: ri === 3,
        fontFace: THEME.bodyFontFace, isTextBox: true, margin: 0, valign: "top", lineSpacingMultiple: 1.1,
      });
      ry += 0.98;
    });
  });
  s.addShape("line", { x: 6.665, y: 1.7, w: 0, h: 5.2, line: { color: CARD_BORDER, width: 1, dashType: "dash" } });
  footer(s, pairLabel);
  return s;
}

clusterSlide("Cluster: Records & Movement", {
  title: "a. Scattered records",
  who: "Tax officers, vehicle owners, checkpoint staff.",
  wrong: "Vehicle and tax details are hard to check — registration, ownership and tax status live in separate, unlinked records.",
  causes: "Slow verification, disputes over tax status, and no quick way to confirm a vehicle at a checkpoint.",
  feature: "Answered by: Vehicles and tax — single registry, owners and tax status in one place.",
}, {
  title: "b. Unseen traffic jams",
  who: "Commuters, traffic police, emergency services.",
  wrong: "People set off without knowing — no one can see congestion building before they're stuck in it.",
  causes: "Lost time, poor routing decisions, and no early warning for officials.",
  feature: "Answered by: Public 3D map — live jam levels, routing and alerts (SIMULATED data today).",
});

clusterSlide("Cluster: Enforcement in the Field", {
  title: "c. Manual checkpoints",
  who: "Checkpoint officers, drivers.",
  wrong: "Each vehicle is checked by hand — officers search plates and tax status manually, with no shared system.",
  causes: "Slow checks, inconsistent enforcement, missed tax-due vehicles.",
  feature: "Answered by: Checkpoints, plate reading — plate search, camera capture, tax-due alerts.",
}, {
  title: "d. Disconnected cameras",
  who: "Traffic and security officers, CCTV operators.",
  wrong: "Footage is not linked to records — footage exists across many cameras with no link to vehicle or case files.",
  causes: "Evidence is hard to find; detections are never tied back to a registry.",
  feature: "Answered by: Camera Vision, live camera — detection linked to records, officer-reviewed.",
});

clusterSlide("Cluster: Information & Oversight", {
  title: "e. Hard-to-find information",
  who: "Citizens, ministry front-desk staff.",
  wrong: "Laws and services are unclear — documents are scattered across offices and formats.",
  causes: "Repeated office visits, confusion, and reliance on word of mouth.",
  feature: "Answered by: Documents, WhatsApp — AI answers grounded in official documents, with citations.",
}, {
  title: "f. No single audit trail",
  who: "Ministries, oversight bodies, department heads.",
  wrong: "Actions are hard to trace — each department sees only its own slice, with no shared record of who did what.",
  causes: "No accountability trail, duplicated effort, no way to measure the whole system.",
  feature: "Answered by: Roles and audit log — one overview, role-based access, full audit trail.",
});

// ===================================================================
// SLIDE 7 — THE BOARD, SOLVED
// ===================================================================
{
  const s = bgSlide(BG);
  pageTitle(s, "Part 1 — The Investigation", "The Board, Solved");
  const items = [
    ["a. Scattered records", "Answered by: Vehicles and tax", GREEN, "solid"],
    ["b. Unseen traffic jams", "Answered by: Public 3D map — SIMULATED\ntoday; real data is a next step", AMBER, "dash"],
    ["c. Manual checkpoints", "Answered by: Checkpoints, plate reading", GREEN, "solid"],
    ["d. Disconnected cameras", "Answered by: Camera Vision, live camera", GREEN, "solid"],
    ["e. Hard-to-find information", "Answered by: Documents, WhatsApp", GREEN, "solid"],
    ["f. No single audit trail", "Answered by: Roles and audit log", GREEN, "solid"],
  ];
  const cardW = 3.72, cardH = 1.95, gapX = 0.35, gapY = 0.45;
  const startX = 0.71, startY = 2.05;
  const centers = [];
  items.forEach(([title, feature, color], i) => {
    const col = i % 3, row = Math.floor(i / 3);
    const x = startX + col * (cardW + gapX);
    const y = startY + row * (cardH + gapY);
    centers.push([x + cardW / 2, y + cardH / 2, color]);
    pinnedCard(s, { x, y, w: cardW, h: cardH, tag: null, title, body: feature, borderColor: color });
  });
  const pairs = [[0, 3, GREEN], [1, 2, AMBER], [2, 5, GREEN], [0, 4, GREEN], [4, 5, GREEN], [1, 5, AMBER]];
  pairs.forEach(([a, b, color]) => {
    string(s, centers[a][0], centers[a][1], centers[b][0], centers[b][1], color, color === AMBER ? "dash" : "solid");
  });
  footer(s, "The Board, Solved — each problem linked to the SOMGOV feature that answers it");
  s.addNotes(
    "Every red string becomes a feature. Five of the six are answered directly today. Traffic — problem b — stays amber on purpose: the 3D map shows jam levels, but that data is simulated for this demo. Real-time traffic integration is on our next-steps list, not a claim we're making today."
  );
}

// ===================================================================
// SLIDE 8 — FEATURES OVERVIEW (rendered from the project's own features.svg)
// ===================================================================
{
  const s = bgSlide(BG);
  pageTitle(s, "Part 2 — The Platform", "Twelve Parts of One Platform");
  const area = svgArea(1.75, 6.95);
  renderSvg(s, featuresSvg, area, { skip: 3, headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace });
  footer(s, "Features Overview — a camera detection does not establish a violation");
  s.addNotes(
    "Twelve parts, one platform. We'll walk through the system design next, then look at four of these in more depth with real screens from the running app."
  );
}

// ===================================================================
// SLIDE 9 — HOW IT WORKS / SYSTEM DESIGN (rendered from the real architecture SVG)
// ===================================================================
{
  const s = bgSlide(BG);
  pageTitle(s, "Part 2 — The Platform", "How It Works");
  const area = svgArea(1.75, 6.95);
  renderSvg(s, systemDesignSvg, area, { skip: 3, headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace });
  footer(s, "System Design — Next.js, Fastify/TypeScript, MongoDB Atlas, Python vision, MapLibre");
  s.addNotes(
    "This is the real system design, not a simplified stand-in: a Next.js web app in front, a Fastify/TypeScript API enforcing roles on the server, MongoDB Atlas holding the registry and audit trail, Cloudflare R2 for video and document storage, a Python worker for plate reading and vehicle detection, a language model behind the WhatsApp assistant, and MapLibre/MapTiler/OpenStreetMap for the 3D map. Everything shares this one data layer instead of living in six separate systems."
  );
}

// ===================================================================
// SLIDE 10 — PUBLIC VIEW & COMMAND DASHBOARD (real screenshots)
// ===================================================================
{
  const s = bgSlide(BG);
  pageTitle(s, "Part 2 — The Platform", "Public View & Command Dashboard");
  realScreenshot(s, 0.6, 1.85, 7.15, 3.1, path.join(SHOTS, "public_3d_traffic_map_simulated_traffic_data.jpeg"), "Public 3D map — live screenshot (jam levels are SIMULATED, labeled in-app)");
  realScreenshot(s, 0.6, 5.05, 7.15, 1.75, path.join(SHOTS, "command_dashboard.jpeg"), "Command dashboard — live screenshot");
  const bullets = [
    "Public home page: a 3D map of Mogadishu with jam levels in green, yellow, orange and red, the visitor's own location, directions and alerts.",
    "Command dashboard (internal): one overview of vehicles, detections, cameras, incidents, checkpoints, documents and users.",
  ];
  let by = 2.0;
  bullets.forEach((b) => {
    s.addShape("ellipse", { x: 8.1, y: by + 0.09, w: 0.09, h: 0.09, fill: { color: RED } });
    s.addText(b, {
      x: 8.35, y: by - 0.08, w: 4.4, h: 1.1, fontSize: 13, color: TEXT, fontFace: THEME.bodyFontFace,
      isTextBox: true, margin: 0, valign: "top", lineSpacingMultiple: 1.15,
    });
    by += 1.25;
  });
  s.addText("Solves problems b, f", {
    x: 8.35, y: 6.55, w: 4.4, h: 0.4, fontSize: 11.5, color: GREEN, bold: true, italic: true,
    fontFace: THEME.bodyFontFace, isTextBox: true, margin: 0,
  });
  footer(s, "Public View & Command Dashboard — real screenshots from the running app");
  s.addNotes(
    "Both screens here are live screenshots of the running app, not mockups. The public home page shows the 3D map — notice the SIMULATED badge is built into the product itself, not just a label we added for this deck. Behind that, the command dashboard gives officials one overview across every module."
  );
}

// ===================================================================
// SLIDE 11 — CHECKPOINTS & CAMERA VISION (real screenshots)
// ===================================================================
{
  const s = bgSlide(BG);
  pageTitle(s, "Part 2 — The Platform", "Checkpoints & Camera Vision");
  realScreenshot(s, 0.6, 1.85, 5.95, 4.95, path.join(SHOTS, "checkpoint_desk.jpeg"), "Checkpoint desk — live screenshot (plate & name redacted for this deck)");
  realScreenshot(s, 6.75, 1.85, 5.95, 4.95, path.join(SHOTS, "camera_vision_recorded_video.jpeg"), "Camera Vision — live screenshot");
  statusChip(s, 0.75, 1.55, 2.3, "Checkpoints: live app", GREEN);
  statusChip(s, 6.9, 1.55, 2.3, "Camera Vision: RECORDED", "4472C4");
  footer(s, "Checkpoints & Camera Vision — plate search, tax-due alerts, recorded detection; officer-reviewed before any violation");
  s.addNotes(
    "The checkpoint desk is where officers search plates, capture from the camera, and see tax-due alerts as they come in — we've redacted the sample plate and the signed-in officer's name for this deck. Camera Vision works on uploaded recordings: an officer uploads footage and the system detects and tracks vehicles in it, always labeled RECORDED. Violations is the review step behind both screens — a detection is only ever a lead until an officer confirms it."
  );
}

// ===================================================================
// SLIDE 12 — VEHICLES & TAX, LIVE CAMERA & CCTV REGISTRY (text-forward; no screenshots yet)
// ===================================================================
{
  const s = bgSlide(BG);
  pageTitle(s, "Part 2 — The Platform", "Vehicles & Tax, Live Camera & CCTV Registry");
  const cards = [
    ["Vehicles & Tax", "Vehicle registry, owners, and tax status — tax status and licence status are kept separate.", "a"],
    ["Live Camera", "Reads number plates in real time and checks them against the registry. Labeled LIVE, distinct from recorded uploads.", "c, d"],
    ["CCTV Registry", "Every camera, its district, location and online status.", "d"],
  ];
  const w = 3.843, gap = 0.3, startX = 0.6, y = 2.0, h = 4.4;
  cards.forEach(([title, body, tag], i) => {
    const x = startX + i * (w + gap);
    pinnedCard(s, { x, y, w, h, tag: `solves problem ${tag}`, title, body, borderColor: GREEN });
  });
  s.addText("Screens for these three are still in build — screenshots will be added once the UI is ready; nothing here is a finished claim.", {
    x: 0.6, y: 6.55, w: 12.1, h: 0.4, fontSize: 10.5, color: AMBER, italic: true,
    fontFace: THEME.bodyFontFace, isTextBox: true, margin: 0,
  });
  footer(s, "Vehicles & Tax, Live Camera & CCTV Registry");
  s.addNotes(
    "These three don't have finished screens to show yet, so we're keeping this slide honest and text-only rather than mocking something up. Vehicles and tax sit in one registry with tax and licence status deliberately kept separate. Live Camera reads plates in real time against that same registry. CCTV Registry gives officials a map of every camera, its district, and whether it's online."
  );
}

// ===================================================================
// SLIDE 13 — DOCUMENTS, WHATSAPP ASSISTANT & USERS/AUDIT (real screenshot for Documents)
// ===================================================================
{
  const s = bgSlide(BG);
  pageTitle(s, "Part 2 — The Platform", "Documents, Assistant & Access Control");
  realScreenshot(s, 0.6, 1.85, 6.6, 4.95, path.join(SHOTS, "documents.jpeg"), "Documents & Ministries — live screenshot");
  const cards = [
    ["WhatsApp Assistant", "Somali/English questions, and tax-due reminders sent to vehicle owners.", "e"],
    ["Users, Roles & Audit Log", "Each role sees only what it may; every action is logged.", "f"],
  ];
  const w = 4.95, y = 1.85, h = 2.38, gap = 0.19, startX = 7.5;
  cards.forEach(([title, body, tag], i) => {
    const y2 = y + i * (h + gap);
    pinnedCard(s, { x: startX, y: y2, w, h, tag: `solves problem ${tag}`, title, body, borderColor: GREEN });
  });
  footer(s, "Documents, Assistant & Access Control");
  s.addNotes(
    "Documents & Ministries is a live screenshot — it grounds every answer in real official documents and always cites its source. The WhatsApp assistant lets citizens ask questions in Somali or English and receive tax-due reminders directly. Users, Roles and the Audit Log make sure each role only sees what it should, with every action recorded."
  );
}

// ===================================================================
// SLIDE 14 — WHAT'S REAL TODAY VS. SIMULATED
// ===================================================================
{
  const s = bgSlide(BG);
  pageTitle(s, "Part 2 — The Platform", "What's Real Today vs. Simulated");
  const cols = [
    { label: "REAL TODAY — shown live in this deck", color: GREEN, items: [
      "Public 3D map, command dashboard",
      "Checkpoint desk: plate search & tax-due alerts",
      "Camera Vision: recorded-footage detection & tracking",
      "Documents & Ministries: AI answers with citations",
    ]},
    { label: "REAL TODAY — not yet screenshotted", color: "4472C4", items: [
      "Vehicle & tax registry and lookups",
      "Live camera plate reading against the registry",
      "CCTV registry; roles, permissions & audit logging",
    ]},
    { label: "SIMULATED / NEXT STEP", color: AMBER, items: [
      "Public map jam levels (green/yellow/orange/red)",
      "[ADD FIGURE + SOURCE] — any adoption or usage numbers",
      "Real-time traffic data integration",
      "Pilot deployment with a named department [ADD PARTNER + SOURCE]",
    ]},
  ];
  const w = 3.85, gap = 0.25, startX = 0.6, y = 1.95;
  cols.forEach((col, i) => {
    const x = startX + i * (w + gap);
    s.addShape("roundRect", { x, y, w, h: 4.6, rectRadius: 0.07, fill: { color: CARD }, line: { color: col.color, width: 1.25 } });
    s.addText(col.label, {
      x: x + 0.25, y: y + 0.2, w: w - 0.5, h: 0.6, fontSize: 12.5, color: col.color, bold: true,
      fontFace: THEME.bodyFontFace, isTextBox: true, margin: 0,
    });
    s.addText(col.items.map((t) => ({ text: t, options: { bullet: { code: "2013" }, breakLine: true } })), {
      x: x + 0.25, y: y + 0.9, w: w - 0.5, h: 3.5, fontSize: 11, color: TEXT,
      fontFace: THEME.bodyFontFace, isTextBox: true, margin: 0, valign: "top", paraSpaceAfter: 10, lineSpacingMultiple: 1.15,
    });
  });
  footer(s, "What's Real Today vs. Simulated — no invented numbers or partners");
  s.addNotes(
    "We want to be precise about what exists today. The left column is what we just showed you, live. The middle column also runs today but we didn't have a clean screenshot ready for this deck. The right column is explicitly simulated or a next step — the traffic jam levels are the clear example, and we have not inserted any invented adoption numbers or named partners."
  );
}

// ===================================================================
// SLIDE 15 — NEXT STEPS
// ===================================================================
{
  const s = bgSlide(BG);
  pageTitle(s, "Closing", "Next Steps");
  const steps = [
    ["1", "Confirm a pilot department & district", "[ADD PARTNER + SOURCE] for the first checkpoint or camera rollout."],
    ["2", "Connect a real traffic data source", "Replace simulated jam levels with a live feed or partner data."],
    ["3", "Run a controlled officer review cycle", "Validate the detection \u2192 officer review \u2192 violation workflow end to end."],
    ["4", "Security & data-governance review", "Confirm role access, audit logging and data handling meet government requirements."],
  ];
  const w = 2.845, gap = 0.25, startX = 0.6, y = 2.1, h = 3.9;
  steps.forEach(([num, title, body], i) => {
    const x = startX + i * (w + gap);
    s.addShape("ellipse", { x: x + w / 2 - 0.28, y: y - 0.05, w: 0.56, h: 0.56, fill: { color: "000000" }, line: { color: GREEN, width: 1.5 } });
    s.addText(num, { x: x + w / 2 - 0.28, y: y - 0.05, w: 0.56, h: 0.56, fontSize: 20, bold: true, color: GREEN, align: "center", valign: "middle", fontFace: THEME.headFontFace, isTextBox: true, margin: 0 });
    pinnedCard(s, { x, y: y + 0.7, w, h: h - 0.7, tag: null, title, body, pin: false, borderColor: CARD_BORDER, titleColor: TEXT });
  });
  footer(s, "Next Steps");
  s.addNotes(
    "Four concrete next steps: confirm a pilot department and district to start with, connect a real traffic data source to replace the simulated jam levels, run a controlled review cycle so officers validate the detection-to-violation workflow end to end, and complete a security and data-governance review before any wider rollout."
  );
}

// ===================================================================
// SLIDE 16 — CLOSING
// ===================================================================
{
  const s = bgSlide(BG);
  [[0.6, 0.5], [12.5, 0.5], [0.6, 7.0], [12.5, 7.0]].forEach(([px, py]) => {
    s.addShape("ellipse", { x: px, y: py, w: 0.12, h: 0.12, fill: { color: PIN }, line: { color: "6B6B70", width: 0.5 } });
  });
  s.addText("One Government.\nOne Intelligent Platform.", {
    x: 0.9, y: 2.5, w: 11.5, h: 1.7, fontSize: 40, color: TEXT, bold: true,
    fontFace: THEME.headFontFace, isTextBox: true, margin: 0, lineSpacingMultiple: 1.05,
  });
  s.addShape("line", { x: 0.95, y: 4.35, w: 3.6, h: 0, line: { color: GREEN, width: 2 } });
  s.addText("SOMGOV — Qaran", {
    x: 0.9, y: 4.55, w: 8, h: 0.4, fontSize: 15, color: TEXT, bold: true,
    fontFace: THEME.bodyFontFace, isTextBox: true, margin: 0,
  });
  s.addText("Questions & discussion", {
    x: 0.9, y: 4.95, w: 8, h: 0.4, fontSize: 13, color: MUTED, italic: true,
    fontFace: THEME.bodyFontFace, isTextBox: true, margin: 0,
  });
  s.addNotes(
    "That's the board, solved, and the platform behind it. I'm glad to take questions — on the technology, on the pilot timeline, or on anything you'd like to see in more depth."
  );
}

(async () => {
  const outPath = path.join(FIGMA, "..", "SOMGOV_Presentation.pptx");
  await pres.writeFile({ fileName: outPath });
  console.log("Wrote", outPath);
})();
