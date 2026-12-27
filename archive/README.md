# SOMGOV archive

Archived in **P1.3 (safe archiving and core refactor)** on branch `refactor/anpr-core`, from baseline commit `c1a58ab275ebdfb1e853270d4c82c7e336447048`.

The active proof of concept is narrowed to vehicle registration, tax verification, camera configuration, Camera Vision and recorded-video playback, the CV/OCR baseline, the dashboard, audit logs, users/RBAC and storage. Everything below was moved out of the active application. **Nothing was deleted.** Files were moved with `git mv`, so `git log --follow` still works, and contents are byte-identical to the baseline.

## Rules for this folder

- Not part of the active app. Archive files are outside the pnpm workspace globs (`apps/*`, `packages/*`), outside every `tsconfig` `include`, outside the Tailwind `content` globs, and ignored by ESLint (`archive/**` in `eslint.config.js`).
- Nothing active may import from `archive/`. To restore a module, move it back to its original path and reconnect it explicitly (routes in `apps/api/src/app.ts`, startup in `apps/api/src/index.ts`, navigation in `apps/web/src/components/shell.tsx`, dependencies in `package.json` with a regenerated lockfile).
- Relative imports inside archived files still assume their **original** location. They are not expected to compile in place.
- No credentials were copied here. `.env` files are not tracked, and `mixed-originals/.env.example` contains placeholders only.

## Layout

Each category keeps the original repository-relative path underneath it: `archive/<category>/<original path>`.

### `government-ai/`: chatbot, RAG, knowledge base

| Original path | Notes |
| --- | --- |
| `apps/api/src/ai/` | LLM providers (Anthropic/OpenRouter), embeddings, hybrid RAG, intent router, semantic cache, session memory, BullMQ ingestion/WhatsApp workers, WhatsApp agent, messaging adapters |
| `apps/api/src/knowledge.ts` | Assistant answering, document extraction, WhatsApp inbound handler |
| `apps/api/src/routes/knowledge.ts` | Mixed: `/documents`, `/assistant/*`, `/whatsapp/*`, `/webhooks/whatsapp`, `/public/*` (public traffic, route, nearby, chat). Every part is out of scope, so it moved whole |
| `apps/api/src/routes/ai-admin.ts` | `/ai/*` admin: documents, ministries, bot settings, conversations |
| `packages/shared/src/rag.ts`, `rag.test.ts` | Chunk access rules and ranking. Its test moved with it |
| `packages/shared/src/ai-schemas.ts` | Zod schemas for AI admin |
| `prompts/` | System prompts loaded by `ai/prompts.ts` |
| `apps/web/src/app/(console)/documents/` | Knowledge-base console page |
| `apps/web/src/app/(public)/ask/` | Public chatbot page |
| `docs/SOMGOV_AI_ARCHITECTURE.md`, `docs/SOMGOV_AI_MONGODB_SCHEMA.md` | AI design docs |

Reason: the government chatbot, RAG and knowledge base are outside the vehicle/tax proof of concept.

### `whatsapp/`: WhatsApp integration and automated messages

| Original path | Notes |
| --- | --- |
| `apps/api/src/whatsapp.ts` | whatsapp-web.js session (depended on the missing `vendor/whatsapp-web.js`) |
| `apps/api/src/ultramsg.ts` | UltraMsg sender for automated tax-due WhatsApp messages to vehicle owners |
| `apps/web/src/app/(console)/whatsapp/` | WhatsApp console page |

Reason: automated WhatsApp messages and external enforcement actions are disabled in the demo. The active replacement, `apps/api/src/tax-alerts.ts`, keeps only the in-app checkpoint reminder (notification + WebSocket + audit), with the same cooldown and the same `live`/`recorded`-only rule. It sends nothing outside the system and still records `establishesViolation: false`.

### `ministries/`: ministries management

| Original path | Notes |
| --- | --- |
| `apps/web/src/app/(console)/ministries/` | Ministries console and test chat |

The `/ministries` API endpoint was removed from `apps/api/src/routes/system.ts`; the full original is in `mixed-originals/`. The ministry/department/document seed data and the ministry upsert in `ensureIndexes` were removed from `apps/api/src/seed.ts` (original in `mixed-originals/`). Retained on purpose (small, harmless, and touching them would ripple into RBAC): the `ministryIds` user field and `ministryId` scope check in `@somgov/shared` RBAC, the permissions `document:*`, `ministry:manage` and `assistant:use`, and the now-unused `MINISTRIES` constant and assistant/WhatsApp Zod schemas in `packages/shared/src/constants.ts` / `schemas.ts`.

### `traffic-simulation/`: public traffic simulation and simulation engines

| Original path | Notes |
| --- | --- |
| `apps/api/src/demo-traffic.ts`, `apps/api/src/routes/demo-traffic.ts` | MetaDrive/trajectory demo-traffic stream (`/demo-traffic/*`) |
| `apps/web/src/app/(public)/page.tsx` | Public traffic map + routing (used `/public/traffic`, `/public/route`). Replaced by a minimal sign-in landing page |
| `apps/web/src/components/city-traffic-map.tsx`, `map-skeleton.tsx`, `apps/web/src/lib/road-shapes.json` | Used only by the public map |
| `apps/web/src/components/traffic-sim.tsx`, `city-twin.tsx` | 3D simulation components (already unreferenced; sole users of `three` / `@react-three/*`) |
| `engines/mogadishu-sim/` | C++ traffic simulation engine |

`startSimulator()` (synthetic `trafficObservations` every 8 s) and the `/traffic/simulator` toggle were removed from `apps/api/src/mobility.ts` and `apps/api/src/routes/mobility.ts`. The original `mobility.ts` is in `mixed-originals/`; the endpoint is in git history at the baseline commit.

### `synthetic-data-research/`: CARLA, Blender, MetaDrive

| Original path | Notes |
| --- | --- |
| `apps/carla-cctv/` | CARLA CCTV/ANPR research, Colab/Kaggle notebooks and helpers |
| `apps/blender-cctv/` | Blender synthetic plate/scene generation |
| `apps/metadrive-demo/` | MetaDrive bridge for demo traffic |
| `apps/api/src/routes/carla.ts` | `/carla/*` API (sim seed, ANPR events, registry lookup) |
| `apps/api/scripts/carla-e2e-verify.mjs`, `seed-carla-sim.mjs` | CARLA scripts |

Kept for future synthetic-data research and not part of the active app. No training was run and no datasets were downloaded. Note: `apps/api/src/cv-frames.ts` and `routes/cv-frames.ts` (generic frame-ingest CV pipeline with its own tests) stay active as part of the CV baseline.

### `violation-finder/`

| Original path | Notes |
| --- | --- |
| `apps/api/src/violations.ts` | `/violations/*` footage scan and case API |
| `apps/web/src/app/(console)/violations/` | Violation finder page |
| `apps/web/src/components/case-upload-dialog.tsx`, `apps/web/src/lib/case-upload.ts` | Case upload UI |

Reason: detections never establish a violation in this proof of concept.

### `mixed-originals/`: baseline copies of refactored mixed-purpose files

These files **stay active** in their original locations in a reduced form. Here they are untouched byte copies of the baseline, so the removed parts can be recovered:

`apps/api/src/app.ts`, `apps/api/src/index.ts`, `apps/api/src/mobility.ts`, `apps/api/src/routes/system.ts`, `apps/api/src/seed.ts`, `apps/api/src/flows.integration.test.ts` (with the `/public/traffic`, `/public/chat`, `/whatsapp/inbound` and 11-step demo tests), `apps/web/src/components/shell.tsx`, `sidebar-search.tsx`, `user-menu.tsx`, `apps/web/src/app/(console)/command/page.tsx`, `apps/api/package.json`, `apps/web/package.json`, `packages/shared/package.json`, `packages/shared/src/index.ts`, `pnpm-workspace.yaml`, `.env.example`, `README.md`.

## Dependencies removed from the active manifests

| Package | Manifest | Only user |
| --- | --- | --- |
| `whatsapp-web.js` (`file:../../vendor/whatsapp-web.js`, missing) | api | `whatsapp.ts` |
| `bullmq` | api | `ai/workers/queues.ts` |
| `mammoth`, `pdf-parse`, `xlsx` | api | `ai/ingest/extract.ts`, `knowledge.ts` |
| `three`, `@react-three/fiber`, `@react-three/drei`, `@types/three` | web | `traffic-sim.tsx` |
| `react-markdown` | web | `ministries/page.tsx` |

`pnpm-lock.yaml` was **not** regenerated in P1.3 (pnpm is not installed in this environment). Run `pnpm install` in P1.4 to bring the lockfile back in line with the manifests. To restore an archived module, add its dependencies back first.
