# Architecture

```
web (Next.js) ──REST/WS──► api (Fastify) ──► Mongo / Redis / object store
                               ▲
                               │ ingest
                          cv-service (FastAPI)
                               │
                         WhatsApp web.js / Cloud webhook
```

Sensitive reads/writes write `auditLogs`. Public traffic and public chat never expose plates, owners, or private camera feeds. Ministry RAG filters chunks by ministry + access before generation.
