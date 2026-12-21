# SOMGOV brief — implementation status (audit)

Audit date: 2026-12-20. Written for: the project owner and engineers picking up the work.
Method: file and route presence checked in the repo. Behaviour was **not** end-to-end tested unless stated.

## Module status

| Module | Brief requirement | Evidence in repo | Status |
|---|---|---|---|
| A. Vehicle & tax | Registry, plate categories, tax records, status colours, search | `apps/web/src/app/(console)/vehicles`, `tax`; `packages/shared/src/constants.ts` lists `bajaj` as a category | Present, not verified against the brief's full field list |
| A. Plate formats | Authentic Somali formats per category, no invented formats | `packages/shared/src/plate.ts` (Bajaj-specific OCR fix) | Partial. Format rules need verified Somali samples (see Blockers) |
| B. Traffic scenes | Scene + camera + video upload, R2 storage, JSON events, timestamp sync | `apps/web/.../traffic`, `demo-traffic`; `apps/api/src/storage.ts` (S3/R2 client, multipart upload) | Partial. Upload and storage exist. Prepared-video event timeline and loop/seek sync not verified |
| C. Checkpoints | Create checkpoints, assign cameras and users, alert review | `apps/web/.../checkpoints`; API `routes/mobility.ts`, `records.ts` | Partial. Automatic assigned-camera load for checkpoint users not verified |
| D. Live camera recognition | Browser capture, server YOLO + OCR, Somali validation, tax lookup | `apps/web/.../live`, `camera-vision`; `apps/api/src/routes/cv-frames.ts`, `vision.ts` | **DEFERRED** (not a blocker). Code exists but is not in scope or tested now |
| E. Documents | PDF upload, indexing, RAG search, internet fallback | `apps/web/.../documents`; `apps/api/src/ai/rag/hybrid.ts`, `ai/workers/ingestion.ts`, `knowledge.ts` | Present (RAG and ingestion). Internet fallback not verified |
| F. WhatsApp assistant | whatsapp-web.js, Somali/English, RAG answers | `apps/api/src/whatsapp.ts`, `ai/messaging/whatsapp-web.ts`; console page `(console)/whatsapp` (added 2026-12-20) | Partial. Connect/on-off/QR present. Replies fail with the vendored library (see Known issues) |
| G. Public traffic | Public map, approved traffic info | `apps/web/src/components/map-view.tsx` (MapLibre); `(public)/page.tsx` | Present. Public-only data filter not verified |
| Roles / RBAC | Admin, Traffic, Checkpoint, Public | `packages/shared` permissions; `rbac.integration.test.ts` | Present (test exists). Checkpoint camera lock not verified |
| Dashboard | Admin KPIs | `(console)/command/page.tsx` | Present, content not verified |
| Security | Audit log, rate limits, signed URLs, private R2 | audit page, API rate limits in config | Partial. Signed URL and private bucket settings not verified |

## Decision (owner, 2026-12-20)

- **Traffic (module B) does not need a GPU.** It is a demo using exactly **5 pre-generated videos**, each with a timestamp-based JSON event file. No CUDA, YOLO or OCR is needed for it.
- Traffic work proceeds now: smooth playback, continuous looping, synchronized alerts, and checkpoint users monitoring their assigned camera's demo video and events.
- **Live Camera Recognition (module D) is DEFERRED.** It is not a blocker for the current project. Skip it, do not install or wait for GPU, YOLO or OCR. The architecture stays ready for it later, but it is not implemented or tested now.

## Blockers (current)

1. **Traffic demo assets.** The 5 videos and their event JSON files must be present in the repo or R2 to test traffic end to end. Not yet verified as present.
2. **Verified Somali plate samples.** The brief forbids invented plate formats. Plate validation rules need real samples per category (private car, Bajaj, government, commercial). Needed before any plate validation is treated as correct.
3. **Credentials.** R2 bucket keys and OpenRouter key must be provided by the owner through `.env`. Not created or changed by the audit.

**Deferred (not a blocker):** GPU for live recognition (module D).

## Implemented (2026-12-20): traffic events and checkpoint assignments

**Traffic event standard** (`packages/shared/src/traffic-events.ts`)
- Standard file: `{ sceneId, cameraId, events: [{ id, timestamp, plateNumber?, vehicleId?, taxStatus?, confidence?, evidenceImage? }] }`. Timestamps are seconds from the start. Ids must be unique; duplicates are rejected.
- Legacy adapter: existing per-frame files (e.g. `apps/web/public/cctv/cam-km4.json`) are read only. One event is produced per track, at the first frame with a plate read. The source file is not modified.
- Playback sync: each event fires once per loop cycle. Loop wrap and seek-back re-arm events. A forward seek past 1.5 s marks skipped events without alerting. A paused video fires nothing.

**Checkpoint assignments** (dynamic, no hardcoded mappings)
- `PATCH /checkpoints/:id`: name, camera list, explicit camera sharing (admin, `user:manage`). Conflicts return 409.
- Sharing rule: a camera can be on two checkpoints only if both enable `allowCameraSharing`.
- `PATCH /checkpoints/:id/users`: admin sets which checkpoint users belong to a checkpoint. Non-checkpoint roles are rejected (400).
- `GET /cameras/:id/traffic-events`: checkpoint users get 403 for cameras not on their checkpoints. The backend checks this on every request, so assignment changes apply immediately.

**Pages**
- `/checkpoint-admin`: admin assigns cameras, sharing and users. Cameras held by another checkpoint are locked.
- `/checkpoint-monitor`: checkpoint user sees their checkpoint and camera automatically. Video loops, alerts appear at their timestamps.

**Tests run**
- `traffic-events.test.ts`: 12 pass. `checkpoint-assignments.test.ts`: 9 pass. `checkpoint-assignments.integration.test.ts`: 5 pass (in-memory DB). `rbac.integration.test.ts`: 2 pass (no regression).
- Browser check (local, seeded demo accounts): admin page loads real cameras with locks; checkpoint user sees KM4 and its video; a temporary fixture fired its two alerts at 3.0 s and 8.0 s, once each. The fixture was then deleted.

**Data notes**
- The live checkpoint user had been on Airport Checkpoint instead of KM4. Cause not determined. Restored to KM4 via the new endpoint. The integration tests use an in-memory database, so they did not cause it.
- The legacy KM4 file has **0 readable plates** (3,627 `too_small`, 284 `unreadable`), so it produces no alerts. This is correct: the adapter does not invent plates. Real demo event files are needed for alerts.
- Event files may start with a UTF-8 BOM (common on Windows). The loader strips it.

**Still to do**
- 5 demo videos and their standard event JSON files (to be generated).
- Verify the loop wrap in the browser (covered by unit test only).
- Admin UI for checkpoint users' creation (uses existing Users page).

## Implemented (2026-12-20): Camera Vision upload workflow

Old analysis pipeline removed from the upload path. Upload only stores the prepared video and its optional events JSON.

- Flow: pick camera → scene name → video (MP4/MOV) → optional events JSON → Upload. One create call returns every part URL and the events URL. Parts upload in parallel (4 at a time). Complete validates the events file, then marks the scene `READY`. No `visionJobs` row, no worker queue, no thumbnails, no re-encode.
- API: `POST /vision/scenes` (returns `upload.parts` and `upload.events`), `PUT /vision/scenes/:id/events` (local storage and relay only), `POST /vision/scenes/:id/upload/complete` (sets `READY`, validates events before completing the multipart, no `enqueueJob`), `GET /vision/scenes/:id/events` (new). The per-part `/sign` route is removed. The manual `/analyze` route still exists but upload never calls it.
- Events are validated at complete: standard format, unique ids, and `cameraId` must match the scene camera. Wrong camera → 400 `CAMERA_MISMATCH`, scene stays `UPLOADING`.
- Traffic page: scenes without tracks play the stored video with loop, load events, run the registry tax lookup for plates, and sync alerts to the video clock. Uploads still in progress are not listed on Traffic.
- Camera Vision page: analysis counters, "Retry analysis", and per-scene Vehicles/Plates lines removed.
- Storage: S3/R2 uses presigned PUT for parts and events. Local storage uses the API routes.

Tests and checks run:
- `vision.integration.test.ts`: 9/9 pass. Covers READY with no job, events served, wrong camera rejected, media Range 206.
- Browser (localhost, admin account): uploaded `cam-bakara_raw.mp4` (3,485,630 bytes) with a 2-event file. Scene reached `READY`, `verifiedSize` matches the file exactly, `visionJobs` count for the scene = 0. Traffic page played the video (duration 11.1 s, loop on). Alerts fired at 0:03 (unreadable plate) and 0:08 (MGD-4821, GREEN, 91%), and re-armed on loop.
- Web typecheck: no errors in the changed files.

Direct-to-R2 status (not confirmed working):
- The live API runs in S3 mode (R2 configured in root `.env`). The first browser attempt failed with "Network error", which is the browser blocking the direct PUT to R2. This is most likely a missing CORS rule on the bucket. The read-only CORS check returned AccessDenied, so the rules could not be inspected.
- Behaviour now: direct first, and if the browser cannot reach storage, the same bytes go through the API relay. The modal shows a notice when relay is used. The relay path was used for the successful test.
- To enable direct uploads, the bucket needs a CORS rule for the web origin (`http://localhost:3000` in dev, plus the production origin): allowed methods `PUT, GET, HEAD`, allowed headers `*`, exposed headers `ETag`. This change is in the Cloudflare account, so the owner must make it.

Known leftovers:
- Test scene "cam bakara raw" (`vscn-9cdda…`, READY) and an abandoned `UPLOADING` scene (`vscn-b07c…`) from the first failed attempt remain in the live DB. Not deleted; awaiting owner confirmation.
- Scene "sayidka" (`vscn-30cdf9…`) still has a QUEUED job created by the old pipeline before this change. Nothing has claimed it. The worker code is untouched.
- The checkpoint monitor page still reads the legacy `data/traffic-events/` files; it does not read events from uploaded scenes yet.
- API typecheck: new code follows the existing `_id` pattern. Three new errors match that pattern.

## Known issues (found during this work)

- `whatsapp-web.js` (vendored at `vendor/whatsapp-web.js`) fails on reply with `canCheckStatusRankingPosterGating is not a function`. The library no longer matches current WhatsApp Web. Fix: upgrade the vendored library. Until then replies fail, but the API no longer crashes (handler now catches the error).
- Message handler in `apps/api/src/whatsapp.ts` previously had no error handling; an unhandled rejection stopped the whole API. Fixed by adding a `catch`.

## Not done in this pass

- No feature was built beyond the WhatsApp control page and the two WhatsApp fixes.
- Module-by-module behavioural tests were not run.
- Phase 5 live recognition accuracy was not measured (no GPU, no verified plate set).

## Suggested next order

1. Traffic (module B): place the 5 demo videos and their JSON events, then verify looping, timestamp alerts and no duplicate alerts on replay.
2. Checkpoints (module C): verify checkpoint users see only their assigned camera's demo video and events.
3. Verify module A against the brief's full field list and tax colour rules.
4. Upgrade `whatsapp-web.js` and test a reply end to end (module F).
5. Live recognition (module D): deferred; revisit only after the owner asks.
