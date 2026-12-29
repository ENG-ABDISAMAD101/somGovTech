# SOMGOV

**One Government. One Intelligent Platform.** Hackathon MVP for Mogadishu: tax & vehicles, smart traffic (2D + 3D), documents/RAG, WhatsApp assistant (Somali + English).

## Quick start

```bash
pnpm install
cp .env.example .env
pnpm --filter @somgov/api start
pnpm --filter @somgov/web dev
```

Open http://localhost:3000 — public traffic — and http://localhost:3000/login for the console.

Password for all demo users: `Mogadishu#Demo1`

| Email | Role |
| --- | --- |
| super@somgov.so | Super admin |
| admin@somgov.so | Admin |
| traffic@somgov.so | Traffic |
| checkpoint@somgov.so | Checkpoint (KM4) |
| public@somgov.so | Public |

## Demo Traffic (MetaDrive → plate / tax / track)

Console: `/demo-traffic` (admin Start/Stop). Bridge: `apps/metadrive-demo`.

```bash
pip install -r apps/metadrive-demo/requirements.txt
# optional real MetaDrive:
# pip install metadrive-simulator
# then set METADRIVE_ENABLED=true in .env
```

Events are always labeled **simulated** and reuse registry tax + licence + tracking — they do not establish violations.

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

## SOMGOV AI (WhatsApp RAG + admin knowledge base)

Upgrade-in-place on the same MongoDB. Hybrid retrieval uses Atlas Vector Search + Atlas Search (RRF); without those indexes the API falls back to in-memory cosine.

| Surface | Path |
| --- | --- |
| Architecture | [`docs/SOMGOV_AI_ARCHITECTURE.md`](docs/SOMGOV_AI_ARCHITECTURE.md) |
| Mongo schema / indexes | [`docs/SOMGOV_AI_MONGODB_SCHEMA.md`](docs/SOMGOV_AI_MONGODB_SCHEMA.md) |
| System prompts | [`prompts/`](prompts/) |
| Local Search (mongot) | `docker compose -f infra/docker/docker-compose.atlas-local.yml up -d` |

Console: `/documents`, `/ministries` (test chat), `/overview`, `/conversations`, `/ai-settings`.  
API: `/ai/*` plus existing `/assistant/*` and `/whatsapp/*`.

Env highlights: `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `OPENROUTER_*` fallback, `REDIS_URL` (BullMQ), `EMBEDDING_DIMENSIONS`, `WHATSAPP_PROVIDER=webjs|cloud`.

## Stack

Next.js · Fastify · MongoDB (Atlas Search / Vector Search) · Redis + BullMQ · MinIO/S3 · Anthropic (+ OpenRouter fallback) · whatsapp-web.js · MapLibre · React Three Fiber · CV

See `PLAN.md` and `docs/`.
