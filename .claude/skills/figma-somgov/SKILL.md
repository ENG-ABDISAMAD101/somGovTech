---
name: figma-somgov
description: Build the SOMGOV design in Figma, page by page, from the real running app. Use when asked to put the project, its screens, system design or features into Figma.
---

# SOMGOV in Figma

Turn the project that exists into a Figma file. The running app is the source of truth; `presentation/SOMGOV_Figma_Spec.md` is a helper and is out of date in places.

## Before starting

1. The Figma tools must be available (`use_figma`, `generate_figma_design`). If they are not, stop and tell the user: in Claude Code the claude.ai Figma connector provides them, so start a new session and check `/mcp` for `claude.ai Figma`; in Cursor open Settings, Tools & MCP, then Connect. Never ask for a password or token in chat.
2. Ask for the Figma file link, or ask whether to create a new file named `SOMGOV`. Work only in that file.
3. The web app must be running on `http://localhost:3000` and the API on port 4000 (`pnpm --filter @somgov/web dev`, `pnpm --filter @somgov/api start`).
4. `use_figma` (writing layers) needs a paid Figma plan with edit access. Capturing screens also works on Starter. If writing is refused, say so and capture the screens only.

## Rules

- Label every data feed `SIMULATED`, `RECORDED` or `LIVE`, on the frame itself.
- A camera detection never establishes a violation. Tax status and licence status stay separate.
- Do not invent features, numbers, partners or approval. Mark anything not in the app `Planned`, and missing figures `[ADD FIGURE + SOURCE]`.
- No real names, phone numbers or number plates. Before capturing a page, replace such text in the browser with `Demo Officer`, `+252 61 000 0000` and `DEMO-001`.
- No government seal or imitation of an official document.
- One page at a time. Show the user each finished page and wait before the next.

## Style (taken from the app)

| Token | Light | Dark |
|---|---|---|
| background | `#F7F8FA` | `#000000` |
| surface | `#FFFFFF` | `#111111` |
| border | `#E5E5E5` | `#262626` |
| text | `#0F172A` | `#F5F5F5` |
| muted text | `#64748B` | `#A3A3A3` |
| primary button | `#0A0A0A` with white text | `#FFFFFF` with black text |

Colour only carries status. Traffic: low `#00E676`, moderate `#FFE600`, heavy `#FF8A00`, severe `#FF1F3D`.

Fonts: `Outfit` for text, `Fraunces` for headings. Desktop frames 1440 x 1024, phone frames 390 x 844. Use auto layout, variables for the colours above (two modes), and components for buttons, cards, chips, table rows, sidebar item and top bar.

## Pages, in order

| # | Figma page | Content |
|---|---|---|
| 00 | Cover | "SOMGOV", "One Government. One Intelligent Platform." |
| 01 | Design system | Variables, type styles, components, both modes |
| 02 | Public screens | `/` (3D traffic map, SIMULATED), `/login`, `/ask` |
| 03 | Officer and admin | `/command`, `/vehicles`, `/tax`, `/traffic`, `/checkpoints`, `/cameras`, `/camera-vision`, `/violations`, `/live`, `/documents`, `/ministries`, `/whatsapp`, `/users`, `/audit` |
| 04 | System design | From `presentation/figma/01-system-design.svg` |
| 05 | Features | From `presentation/figma/02-features.svg` |
| 06 | User flows | Public map to directions; checkpoint plate check; upload to detection to officer review; document question to cited answer |
| 07 | Problem board | From `presentation/figma/04-problem-board.svg` |
| 08 | Phone layouts | Public map, checkpoint desk, ask |

Reports, Demo Traffic, CARLA CCTV, Checkpoint assignments and Checkpoint monitor were removed from the app. Do not design them.

## How to build each screen

1. Capture the live page with `generate_figma_design` into the target page.
2. With `use_figma`, rebuild it on top using the variables and components, and name layers by what they are (`Sidebar/Item/Vehicles`, not `Frame 42`).
3. Add a caption: what the screen is, who uses it, and which problem it answers (a to f below).
4. Compare against the live page and fix differences before moving on.

Problems: a scattered vehicle and tax records; b unseen traffic jams; c manual checkpoints; d disconnected cameras; e hard-to-find official information; f no single audit trail.
