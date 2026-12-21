# SOMGOV — Figma Frame-by-Frame Specification

**One Government. One Intelligent Platform.**
Build reference for the Figma file. Base every screen on the real app screenshots you attach; nothing described here that isn't visible in a screenshot should be built without being marked **"Planned."**

Problem-letter key used throughout (matches the PowerPoint board):
`a` records scattered · `b` traffic invisible · `c` manual checkpoints · `d` disconnected cameras · `e` info hard to find · `f` no audit trail

---

## Real Assets Already Built — Import These First

I can't write to Figma directly from here (no Figma connector in this session), but four of the pages below are **already built as real, importable vector files**, sitting next to this document in `presentation/figma/`:

| File | Import as | Covers |
|---|---|---|
| `04-problem-board.svg` | Page: **Problem Board** | The six pinned problems a–f, radial layout, red string. Same content now also drives PowerPoint slide 3. |
| `02-features.svg` | Page: **Features Overview** | All 12 feature cards in a 4×3 grid. Drives PowerPoint slide 8. |
| `01-system-design.svg` | Page: **System Design** | The real architecture — Next.js, Fastify/TypeScript, MongoDB Atlas, Cloudflare R2, the Python plate-reader/vision worker, the LLM + WhatsApp layer, MapLibre/MapTiler/OpenStreetMap. Drives PowerPoint slide 9. **This replaces the generic "Core Platform" hub described in the System Map section below (§6) — use this file's real architecture instead.** |
| `03-screens-redacted.svg` | Page: **Screens** | Five real, live screenshots of the running app: Public 3D traffic map, Command dashboard, Checkpoint desk, Camera Vision (recorded video), Documents. |

**Import steps (Figma desktop or web):** open your SOMGOV Figma file → for each file above, `File → Import` (or drag the `.svg` straight onto the canvas) → it lands as one frame per file, fully editable (real rects/text/lines, not a flattened image) → drag it onto its own page, named as in the table.

**Privacy note — read before importing:** `03-screens.svg` (without `-redacted`) is the original export and still has the real signed-in tester's name ("Hodan Warsame") and a sample number plate ("AI-5370") baked into two of its five screenshots, unredacted — it was used to capture the screenshots but should not go in front of ministry officials as-is. I generated `03-screens-redacted.svg` alongside it with those two regions blacked out, consistent with the project's own privacy rule, and used only the redacted version in the PowerPoint. **Import `03-screens-redacted.svg`, not the original**, and once you're generating future screenshot exports, either blur that info at the source or swap in a non-identifying demo account.

**Still to build — not yet real, so still spec-only below:** Vehicles & Tax, Live Camera, CCTV Registry and Violations have no screenshot yet (no screen exists to export). Public Tax & Licence Lookup, the WhatsApp Assistant info screen, User Flows, the Phone layouts, and the Design System page are not yet captured either. Everything below this point (§1–§7) is still the original spec for those — build them once the screens exist, and mark anything you build ahead of a real screen **"Planned,"** per the project's own rule.

---

## 0. Global Setup

**Frame sizes**
| Type | Size (px) |
|---|---|
| Desktop screen | 1440 × 1024 |
| Phone screen | 375 × 812 |

**Modes:** every desktop and phone frame gets a Light and a Dark variant, placed as two side-by-side frames sharing the same name with a `/Light` and `/Dark` suffix.

**Fonts**
- Headings: **Fraunces** (serif) — weights: Regular, Medium, SemiBold
- Body / UI: **Outfit** (sans) — weights: Regular, Medium, SemiBold

**Type scale**
| Token | Font | Size / Line height | Weight | Use |
|---|---|---|---|---|
| H1 | Fraunces | 40 / 48 | SemiBold | Page titles |
| H2 | Fraunces | 28 / 36 | Medium | Section headers |
| H3 | Fraunces | 20 / 28 | Medium | Card titles |
| Body | Outfit | 16 / 24 | Regular | Paragraphs, table cells |
| Body Small | Outfit | 13 / 18 | Regular | Captions, meta text |
| Label | Outfit | 14 / 20 | Medium | Buttons, nav items, form labels |
| Mono (plates/IDs) | Outfit | 14 / 20 | Medium, letter-spacing 0.5 | Plate numbers, case IDs |

**Color tokens**

| Token | Light mode | Dark mode |
|---|---|---|
| `bg.base` | `#FFFFFF` | `#0B0B0D` |
| `bg.surface` | `#F5F5F7` | `#1C1C1F` |
| `border.default` | `#E0E0E3` | `#313136` |
| `text.primary` | `#0A0A0A` | `#F2F2F0` |
| `text.secondary` | `#5B5B61` | `#A6A6AC` |
| `status.green` (OK / online / paid) | `#2E9E52` | `#3CA55C` |
| `status.amber` (simulated / pending / due soon) | `#B9790A` | `#E0A530` |
| `status.red` (alert / overdue / offline) | `#C0392B` | `#E05B4C` |
| `accent.link` | `#3056D3` | `#7C98FF` |

**Rule: color is status-only.** Every other surface, icon, border and piece of text uses only black/white/gray tokens above. A status chip = colored 1px border + colored text on a `bg.surface` fill (never a solid color block).

**Core components (build these once, reuse everywhere)**
| Component | Spec |
|---|---|
| Button / Primary | h 44, radius 8, fill `text.primary`, label in `bg.base`, padding 16h |
| Button / Secondary | h 44, radius 8, 1px border `border.default`, label `text.primary`, transparent fill |
| Status Chip | pill, h 28, 1px border in status color, label in same status color, fill `bg.surface` |
| Card | radius 12, 1px border `border.default`, fill `bg.surface`, 24px padding, optional 0/4/12 12%-opacity shadow |
| Top Bar | h 64, full width, fill `bg.base`, bottom 1px border, logo + wordmark left, user/role chip right |
| Sidebar Nav | w 240, full height, fill `bg.surface`, icon(20)+label rows h 44, active row = `border.default` 1px left indicator (not a colored stripe — use a filled 6px dot instead) |
| Data Table Row | h 56, 1px bottom border `border.default`, no zebra striping |
| Map Legend Chip | pill, h 24, dot(8) + label, dot color = jam level |

---

## 1. Page: Cover

One frame, 1440×1024, Dark mode only.

- Centered lockup: "SOMGOV" in Fraunces SemiBold 64, `text.primary`
- Below it, Outfit Regular 18, `text.secondary`: "One Government. One Intelligent Platform."
- Footer, bottom-left: version + date placeholder; bottom-right: "Confidential — Government Briefing"
- No photography on this page — typography only, consistent with the PPT title slide.

---

## 2. Page: Design System

Lay out as a single scrollable frame (1440 wide, auto height), top to bottom:

1. **Color section** — swatch grid: each token above as a 120×120 swatch with hex label beneath, Light row then Dark row.
2. **Typography section** — one row per type-scale token showing live sample text at true size.
3. **Status chip section** — three chips (green/amber/red) with their literal copy examples: "PAID", "SIMULATED", "OVERDUE".
4. **Component section** — Button Primary, Button Secondary, Card, Table row, Sidebar nav item — each shown in both states (default / active) and both modes side by side.
5. **Spacing scale** — a ruler showing 4 / 8 / 12 / 16 / 24 / 32 / 48 px as labeled bars.
6. **Iconography note** — one consistent icon set (outline style, 20px grid, 1.5px stroke), no filled icons mixed in.

Caption: *Reference page — not a product screen. Defines every token used on pages 3–7.*

---

## 3. Page: Public Screens

All frames here exist in Desktop (1440×1024) **and** are mirrored on Page 7 (Phone). Light mode is primary for this page since it's citizen-facing; still build the Dark variant.

### 3.1 Frame "Public / Home Map"
**Real screenshot available** — `presentation/figma/screenshots/public_3d_traffic_map_simulated_traffic_data.jpeg` (in `03-screens-redacted.svg`). It already shows the SIMULATED badge, jam-level legend and alert styling baked into the live app — match the frame below to it rather than designing from scratch.
- Top Bar: SOMGOV wordmark left, language toggle (SO/EN) + "Officer Login" button right.
- Full-bleed 3D map fills the frame below the top bar (base your map styling on the attached screenshot).
- Top-left floating card, w 320: current location readout + search bar.
- Bottom-left floating legend: 4 Map Legend Chips — Green "Clear", Yellow "Moderate", Orange "Heavy", Red "Severe".
- **A `SIMULATED DATA` Status Chip (amber) is pinned directly over the map**, top-right corner of the map canvas — not just in a caption. This label must be visible on the frame itself.
- Right-side floating panel (collapsible), w 360: turn-by-turn directions + active alerts list.
- Caption: *Public home page. Used by any visitor. Solves problem b — map jam levels are simulated demo data; directions and alerts are illustrative.*

### 3.2 Frame "Public / Tax & Licence Lookup"
- Top Bar as above.
- Centered search card, w 480: plate-number input + "Check Status" button.
- Result state (show as a second frame variant "...-Result"): two separate Status Chips side by side — "Tax: Paid" (green) / "Tax: Overdue" (red), and a second pair — "Licence: Valid" (green) / "Licence: Expired" (red) — **kept visually and spatially separate**, never merged into one chip.
- Caption: *Public self-service lookup. Solves problem a — tax status and licence status are shown as two distinct indicators, never combined.*

### 3.3 Frame "Public / Documents & Ministries"
- Top Bar.
- Left column, w 400: list of ministries/document categories.
- Right column: AI answer panel — a question input at top, the answer body below it, and a **"Sources" row of citation chips** under the answer (each chip = short document name, clickable to the source).
- Caption: *Citizen Q&A over official documents. Solves problem e — every AI answer carries a visible citation; this screen never shows an answer without one.*

### 3.4 Frame "Public / WhatsApp Assistant (Info)"
- A simple informational screen (not a chat simulation): phone mockup graphic placeholder `[PHOTO]` showing a sample exchange, plus a "Start on WhatsApp" button and a short explainer of what it can do (status questions, tax-due reminders) in Somali and English side by side.
- Caption: *Marketing/info surface for the assistant, which itself runs inside WhatsApp. Solves problem e.*

---

## 4. Page: Officer & Admin Screens

Spec originally called for dark-mode-primary here — **correction from the real screenshots: the actual admin UI defaults to light mode** with a dark-mode toggle in the top bar. Build Light as primary, Dark as the variant. Desktop only.

### 4.1 Frame "Admin / Command Dashboard"
**Real screenshot available** — `command_dashboard.jpeg` in `03-screens-redacted.svg`. The real UI uses a left sidebar nav (Overview: Command, Users; Operations: Vehicles, Tax, Traffic, Checkpoints, CCTV, Camera Vision, Violations, Live cam — more items than the Design System's generic nav list above; update that list to match), light mode by default with a dark-mode toggle, and 8 stat cards (not 6) — Vehicles, Detections, Cameras online, Open incidents, Checkpoints, Documents, Users, Districts live.
- Top Bar + Sidebar Nav (items: Dashboard, Vehicles & Tax, Checkpoints, Camera Vision, Live Camera, CCTV Registry, Violations, Documents, Users & Roles).
- Content area, 2×3 card grid of stat Cards: Vehicles, Detections (today), Cameras Online, Open Incidents, Active Checkpoints, Documents Indexed — each card = big number (H1 scale) + Label beneath + small trend caption.
- Below the grid: a "Recent Activity" table (Data Table Row component) — columns: Time, User, Action, Module.
- Caption: *One overview across every module. Solves problem f.*

### 4.2 Frame "Admin / Vehicles & Tax"
- Top Bar + Sidebar Nav.
- Filter row: search by plate/owner, status filters.
- Data table columns: Plate (mono token), Owner, Vehicle Type, **Tax Status chip**, **Licence Status chip** (two separate columns — never one combined column).
- Row click → right-side detail drawer, w 420: owner info, tax history, licence history, linked checkpoint/camera detections.
- Caption: *Vehicle registry. Solves problem a.*

### 4.3 Frame "Admin / Checkpoints"
**Real screenshot available** — `checkpoint_desk.jpeg` in `03-screens-redacted.svg` ("KM4 Checkpoint" desk). Shows a plate search bar, a camera-capture button, a "RECORDED" chip on the linked camera card, and a live "Tax due · last minute" feed on the right — the real layout is closer to a two-column search+feed than the list view described below; match the screenshot.
- Top Bar + Sidebar Nav.
- Map or list toggle at top; default to list: each checkpoint row = name, district, assigned officers (avatars), status (Active/Inactive).
- Selected checkpoint detail panel: plate search bar, "Camera Capture" button, a feed of **Tax-Due Alerts** (amber chips) for vehicles recently seen there.
- Caption: *Checkpoint operations. Solves problem c.*

### 4.4 Frame "Admin / Camera Vision (Recorded)"
**Real screenshot available** — `camera_vision_recorded_video.jpeg` in `03-screens-redacted.svg`. Real layout: an "+ Upload scene" button top-right, three stat tiles (Scenes / Processed / In progress), then a scene card with a dark video-thumbnail tile, camera name, and a "COMPLETED" status chip plus a tracked/uncertain vehicle count — simpler than the bounding-box viewer described below; match the screenshot, and treat the viewer-with-filmstrip description as the "Planned" next iteration.
- Top Bar + Sidebar Nav.
- Left: upload zone ("Drop recording or browse") + list of past uploads with processing status (Queued / Processing / Done).
- Right: video frame viewer with bounding boxes drawn around detected vehicles; a filmstrip of tracked frames beneath.
- **A `RECORDED` Status Chip is fixed to the top-left corner of the video viewer**, always visible while footage plays.
- Caption: *Upload-based detection, tracking & framing. Solves problem d — always labeled RECORDED, never implied live.*

### 4.5 Frame "Admin / Live Camera"
- Same viewer layout as 4.4, but the corner chip reads **`LIVE`** (red) instead of `RECORDED` (blue/neutral).
- Right panel: live plate reads streaming in as a list, each row showing plate → registry match → tax status chip.
- Caption: *Real-time plate reading against the registry. Solves problem c/d.*

### 4.6 Frame "Admin / CCTV Registry"
- Top Bar + Sidebar Nav.
- Map view of camera pins by district, plus a table beneath: Camera ID, District, Location, **Online/Offline Status chip**.
- Caption: *Camera inventory and health. Solves problem d.*

### 4.7 Frame "Admin / Violations"
- Top Bar + Sidebar Nav.
- Case list: each row = thumbnail, plate, date, **Status chip: "Pending Review" (amber) / "Confirmed" (green) / "Dismissed" (gray)**.
- Case detail view: footage player, officer notes field, "Confirm Violation" / "Dismiss" buttons.
- Caption: *An officer reviews every case; a detection alone is never a violation. Solves problem d.*
- Note on this frame specifically: do not add a count, percentage or outcome statistic anywhere on this screen — mark any such figure `[ADD FIGURE + SOURCE]` if one is needed later.

### 4.8 Frame "Admin / Documents & Ministries (Editor)"
**Real screenshot available** — `documents.jpeg` in `03-screens-redacted.svg`. Real layout: a "+ Create document" button, 6 stat tiles (Total documents / Indexed / Processing / Failed / Total chunks / Queries this week), then a filter bar (ministries, status, language, type). Match this; it's a stats-and-filters list view, not a two-pane editor.
- Top Bar + Sidebar Nav.
- Document list with upload/index controls; indexing status chip per document.
- Caption: *Back-office counterpart to screen 3.3. Solves problem e.*

### 4.9 Frame "Admin / Users, Roles & Audit Log"
- Top Bar + Sidebar Nav.
- Users table: name, role chip (neutral gray, not a status color), last active.
- Below it, an Audit Log table: Timestamp, User, Action, Module, Result — this table is the literal proof-point for "single view and audit trail."
- Caption: *Role-based access and full audit trail. Solves problem f.*

---

## 5. Page: User Flows

Five flow diagrams, each its own frame (1440 wide, auto height). Use simple boxes (the Card component, small size) connected by arrows — not the crime-board string style, which is reserved for the PowerPoint.

1. **Citizen Tax Lookup → Reminder Opt-in** (solves a): Home Map → Tax & Licence Lookup → Result shown → "Get WhatsApp reminders" → WhatsApp Assistant opt-in.
2. **Checkpoint Plate Check** (solves c): Officer opens Checkpoints → Plate Search or Camera Capture → match against Vehicles & Tax → Tax-Due Alert shown → officer action.
3. **Recorded Footage → Detection → Review** (solves d): Camera Vision upload → processing → detections listed → flagged case sent to Violations → officer Confirms/Dismisses.
4. **Live Plate Read → Registry Match** (solves c/d): Live Camera feed → plate read → registry lookup → result surfaced to Checkpoints in real time.
5. **Citizen Document Question** (solves e): Documents & Ministries search → AI answer drafted → citation attached → answer shown with sources.

Each flow frame gets a one-line caption stating which problem letter it closes the loop on.

---

## 6. Page: System Map

One frame, 1440×1024, built in **both** Light and Dark variants (this is the Figma counterpart to PowerPoint slide 8).

- Center node: "SOMGOV Core Platform."
- Six surrounding nodes, same grouping as the PPT system diagram: Public Map & Alerts · Vehicles & Tax · Camera Vision & Live Camera · CCTV Registry & Violations · Checkpoints · Documents & WhatsApp Assistant.
- Thin connector lines from each node to the center (gray, 1px — not colored; this diagram is about shared data, not status).
- A top caption line: "Command Dashboard & Users/Roles/Audit sit above every node."
- Caption: *How features share one data layer instead of six separate systems. Ties every module back to problem f.*

---

## 7. Page: Phone Layouts

375×812 frames, Light mode primary, mirroring Page 3's public screens:

1. **Phone / Home Map** — same elements as 3.1, stacked vertically: top bar (h 56) → map canvas (fills remaining height) → bottom sheet (collapsed state) containing the legend chips and search; `SIMULATED DATA` chip still pinned over the map itself.
2. **Phone / Tax & Licence Lookup** — single-column version of 3.2; result state keeps the two status chips stacked, clearly separate.
3. **Phone / Documents & Ministries** — single-column chat-style Q&A, citation chips shown as a horizontal scroll row under the answer.
4. **Phone / Alerts & Reminders** — a notifications list screen (tax-due reminders, jam alerts), each row = icon + text + timestamp; this is the mobile landing point for someone arriving from a WhatsApp reminder link.

Caption each frame the same way as its desktop counterpart, noting it's the phone variant.

---

## Build Order Recommendation

1. Design System page first — every other page only consumes it.
2. Public Screens (Desktop), then their Phone mirrors — these are what most viewers will react to first.
3. Officer & Admin Screens.
4. User Flows and System Map last, once the screens they reference exist to screenshot into the flow boxes.

## Screenshot Placeholders

Wherever a frame above says to base it on a screenshot, insert a gray placeholder rectangle labeled `[SCREENSHOT: <frame name>]` until you drop in the real, blurred image (names, phone numbers and plates blurred per the project rules). Anything not shown in a real screenshot and built ahead of the app gets a small gray "Planned" tag in the frame's top-right corner.
