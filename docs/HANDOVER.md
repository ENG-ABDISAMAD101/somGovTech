# SomGovTech handover

Proof of concept: AI-assisted vehicle registration and tax verification on **fictional** registry data. AI readings are **preliminary observations**. They never establish identity, non-registration or a violation, and they never trigger tax reminders or enforcement.

## Architecture
- **Web** (`apps/web`, Next.js, port 3000) calls the **API** (`apps/api`, Fastify, port 4000), backed by MongoDB (Atlas shared database or local isolated demo).
- **CV service** (`apps/cv-service/stdlib_server.py`, port 8000): learned YOLO11n ONNX plate detector (`models/plate/best.onnx`) plus RapidOCR, on CPU. The API calls it for `POST /live/plate-ocr`.
- Registry lookup is exact-text on the normalized plate. Outcomes: `candidate_match`, `no_registry_match` ("not proof of non-registration") and `manual_review`.
- Tax: payment status (`unpaid`, `partially_paid`, `paid_unverified`, `paid_verified`, `no_assessment`) is separate from deadline state and licence expiry. Only verified payments reduce the outstanding balance. `taxStatus` cannot be patched directly (403).
- Archived out-of-scope modules: `archive/README.md`. Synthetic plate generator: `tools/synth-plates`, `docs/synthetic-data.md`.

## Features (working)
Login/RBAC, dashboard, vehicle registry and registration (optional tax assignment), Tax Management (assign tax, record payment with Full payment option, verify, receipts), ANPR Center (image upload), live camera overlay, checkpoint plate lookup, camera configuration, users, audit.
**Unavailable:** Video Analysis / recorded-video processing (worker not running).

## Environment variables (root `.env`, never commit)
`MONGO_URL` (Atlas string, database `somgov_demo_shared`), `JWT_SECRET`, `CV_INGEST_TOKEN`, `SOMGOV_SEED_PASSWORD` (private password for seeded accounts), optional `ADMIN_EMAIL`/`ADMIN_PASSWORD`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_WS_URL`. `.env*` files are git-ignored; see `.env.example`.
One-time Atlas initialisation: `pnpm seed:cloud` (needs `SOMGOV_CLOUD_SEED_CONFIRM=somgov_demo_shared`, refuses a non-empty database, no reset option).

## MongoDB Atlas network access
Atlas only accepts connections from IPs on its Network Access list. If the API fails with a TLS "internal error" or login returns 500, add your current public IP in Atlas > Network Access. The API never falls back to a local database when Atlas is unreachable.

## AI model setup
`models/plate/best.onnx` is git-ignored (AGPL-3.0 metadata, trained on Open Images V7 plates). Copy it into `models/plate/` and check SHA-256 `c90252707a0bd962ece72634b6abce601bb7060e41f61882ed063aa5da8831bf`. Attribution and provenance are in `models/plate/`. Python deps: onnxruntime, opencv-python-headless, numpy, rapidocr-onnxruntime in `apps/cv-service/.venv`.

## Startup (PowerShell, repo root, three windows)
```
cd apps\api; npx tsx src\index.ts
cd apps\cv-service; .\.venv\Scripts\python.exe stdlib_server.py
cd apps\web; $env:NEXT_PUBLIC_API_URL="http://localhost:4000"; $env:NEXT_PUBLIC_WS_URL="ws://localhost:4000/ws"; npx next dev --port 3000 -H 127.0.0.1
```
Checks: `http://127.0.0.1:4000/health` shows `mongo: server`; `http://127.0.0.1:8000/health` shows `modelPresent: true`.
Offline fallback: `pnpm --filter @somgov/api demo` (isolated in-memory database, fictional data).

## Roles
SUPER_ADMIN and ADMIN: everything, including `tax:write`. CHECKPOINT_USER: plate lookup, checkpoints, plate OCR; no financial changes. TRAFFIC_USER: Traffic page only. PUBLIC: no console access. Seeded accounts: `super@`, `admin@`, `traffic@`, `checkpoint@`, `public@` `somgov.so`.

## Demo flow
Dashboard > Vehicle Registry (BN-2290) > Tax Management > ANPR Center upload (paid, part-paid, unmatched, blank, corrupt) > Checkpoint lookup > live camera on a fictional plate. Record and verify a payment, then re-read the plate to see the updated balance.

## Known limitations
- Detector is trained on foreign plates: no Somali plate or OCR accuracy claim. Held-out recall was 77.6%.
- OCR review threshold 0.75 is provisional; confident misreads occur and are never forced into a match.
- Live camera untested with a physical webcam or real motion; CPU latency is about 1-3 s per frame.
- Checkpoint camera tile "online" reflects stored configuration, not a measured connection.
- The shared database lives on Atlas free tier; object storage and the event bus are per machine.
