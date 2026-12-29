# SOMGOV

**Focused proof of concept:** AI-assisted vehicle registration and tax verification from authorized test footage, against fictional registry data. Out-of-scope modules (government AI/RAG, WhatsApp, ministries, public traffic simulation, violation finder, CARLA/Blender/MetaDrive research) are preserved in [`archive/`](archive/README.md) and are not part of the active app.

## Quick start

```bash
pnpm install
cp .env.example .env
pnpm --filter @somgov/api start
pnpm --filter @somgov/web dev
```

Open http://localhost:3000/login for the console.

Password for all demo users: `Mogadishu#Demo1`

| Email | Role |
| --- | --- |
| super@somgov.so | Super admin |
| admin@somgov.so | Admin |
| traffic@somgov.so | Traffic |
| checkpoint@somgov.so | Checkpoint (KM4) |
| public@somgov.so | Public |

## Local demo mode (fictional data only)

```bash
pnpm --filter @somgov/api demo   # API on :4000, isolated in-memory MongoDB in data/demo/
pnpm --filter @somgov/web dev    # web on :3000
```

Demo mode drops `MONGO_URL`, `REDIS_URL`, `OSRM_URL`, S3 settings and any non-local CV/stream URL (it logs each one it ignores), uses an in-memory event bus and local-disk storage, and cannot run with `NODE_ENV=production`. The API opens no camera streams and sends no outbound messages (the WhatsApp sender is archived; tax reminders stay in-app). It seeds only the fictional registry in `apps/api/src/seed.ts` plus the fictional camera fixture `apps/api/src/__fixtures__/geo-test.json`. Delete `data/demo/` to reset it. Automated tests use their own disposable temp database and storage.

## Optional CV service

```bash
# Prefer FastAPI when pydantic is allowed (Docker / Linux):
# pip install -r apps/cv-service/requirements.txt && uvicorn main:app --app-dir apps/cv-service --port 8000

# Windows fallback (no pydantic):
python apps/cv-service/stdlib_server.py
```

## Verify

```bash
pnpm approve-builds --all -y   # first install on pnpm 12
pnpm test
pnpm smoke   # API must be running
```

## Stack

Next.js · Fastify · MongoDB · Redis (optional event bus) · MinIO/S3 · MapLibre · CV / OCR (cv-service, vision-worker)

See `PLAN.md`, `docs/` and the handover guide `docs/HANDOVER.md`.
