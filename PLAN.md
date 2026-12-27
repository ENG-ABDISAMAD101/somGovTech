# SOMGOV plan

One connected platform for Mogadishu: tax & vehicles, smart traffic (map + 3D twin), government documents/RAG, and a Somali/English WhatsApp assistant.

## Defaults chosen

- Local Mongo via `mongodb-memory-server` when `MONGO_URL` is unset (Docker optional).
- Redis optional; falls back to in-process pub/sub.
- Object storage uses `data/object-store` until S3/R2/`MinIO` is configured.
- OpenRouter is optional; grounded retrieval answers until `OPENROUTER_API_KEY` is set.
- WhatsApp demo uses `whatsapp-web.js` (QR connect). Cloud API webhook is present for later.
- Routing uses a labeled Mogadishu demo graph until OSRM is available.
- **Demo Traffic** (`/demo-traffic`): **MetaDrive required** (Python 3.10 venv `D:\mdvenv`). RGB feed = asphalt on open grass (no buildings). Posts `source=simulated` plate locks for 3 cars (GREEN/RED) into `/detections/ingest`.
- **Tax-due WhatsApp (UltraMsg):** when CCTV ingest matches a plate with tax **RED** only, send Somali reminder to the registered owner phone (`ULTRAMSG_*`). Cooldown avoids spam. Not a violation; licence status is unused.

## SOMGOV AI (upgrade in place) — locked

- **Single DB:** MongoDB for AI + tax/vehicles/vision (no Postgres / pgvector).
- **Retrieval:** Atlas Vector Search + Atlas Search → hybrid RRF → rerank (replace in-memory cosine).
- **Local Search:** `infra/docker/docker-compose.atlas-local.yml` (mongot); self-hosted prod needs MongoDB **8.3+** replica set + `mongot`.
- **Queues:** Redis + BullMQ (ingestion, WhatsApp inbound, DLQ, rate limits, session memory, semantic cache).
- **LLM:** Anthropic primary (`ANTHROPIC_MODEL`); OpenRouter fallback behind one interface.
- **WhatsApp:** `MessagingProvider`; ship `whatsapp-web.js`; Cloud API stub.
- **Docs:** [`archive/government-ai/docs/SOMGOV_AI_ARCHITECTURE.md`](archive/government-ai/docs/SOMGOV_AI_ARCHITECTURE.md), [`archive/government-ai/docs/SOMGOV_AI_MONGODB_SCHEMA.md`](archive/government-ai/docs/SOMGOV_AI_MONGODB_SCHEMA.md) (archived in P1.3).

## Phase order

1. Foundation (auth, RBAC, audit, shell)
2. Vehicles / tax / licences
3. CV + checkpoints + WebSocket alerts
4. Traffic map + public site
5. 3D twin
6. Documents + RAG
7. WhatsApp
8. Tests, CI, docs, demo mode

## Run

```bash
pnpm install
cp .env.example .env
pnpm --filter @somgov/api start
pnpm --filter @somgov/web dev
# optional
pip install -r apps/cv-service/requirements.txt
uvicorn apps.cv-service.main:app --app-dir apps/cv-service --port 8000
# Camera Vision worker (CPU) — see docs/CAMERA_VISION.md
# cd apps/vision-worker && pip install -r requirements.txt && python -m vision_worker
```

Demo accounts share password `Mogadishu#Demo1` (`super@`, `admin@`, `traffic@`, `checkpoint@`, `public@somgov.so`).
