# SOMGOV AI — Architecture (Steps 1–2)

**Status:** design locked. No feature code in this deliverable.  
**Decisions:** upgrade in place · single MongoDB · Atlas Vector Search + Atlas Search · Redis + BullMQ · Anthropic primary / OpenRouter fallback · `whatsapp-web.js` first.

---

## 1. Goal

Citizens message a WhatsApp number and receive grounded answers about Somali government services. Admins manage ministries and knowledge documents in the existing console (`/documents`, `/ministries`, `/assistant` → evolved UI). Answers come **only** from the knowledge base; detections never invent policy.

---

## 2. High-level architecture

```mermaid
flowchart TB
  subgraph clients [Clients]
    WA[WhatsApp users]
    Admin[Admin console Next.js]
  end

  subgraph edge [API edge]
    API[Fastify apps/api]
    QR[WhatsApp QR / status]
  end

  subgraph messaging [MessagingProvider]
    WWJS[WhatsAppWebJsAdapter]
    CloudStub[CloudApiAdapter stub]
  end

  subgraph queues [Redis + BullMQ]
    QIngest[queue:ingestion]
    QMsg[queue:whatsapp-inbound]
    QDead[queue:dead-letter]
    Cache[semantic cache + rate limits + session memory]
  end

  subgraph workers [Workers same process or apps/api worker entry]
    WIngest[IngestionWorker]
    WChat[ChatWorker]
  end

  subgraph data [Data plane]
    Mongo[(MongoDB somgov)]
    AtlasVS["$vectorSearch"]
    AtlasTX["$search keyword"]
    MinIO[(MinIO / S3)]
  end

  subgraph llm [LLM]
    Anthropic[Anthropic Claude]
    OpenRouter[OpenRouter fallback]
    Embed[Embeddings provider env]
  end

  WA --> WWJS
  WWJS --> API
  CloudStub -.-> API
  Admin --> API
  API --> QR
  API --> QMsg
  API --> QIngest
  API --> Cache
  QMsg --> WChat
  QIngest --> WIngest
  WIngest --> MinIO
  WIngest --> Embed
  WIngest --> Mongo
  WChat --> Cache
  WChat --> Mongo
  WChat --> AtlasVS
  WChat --> AtlasTX
  WChat --> Anthropic
  WChat -.-> OpenRouter
  API --> Mongo
  API --> MinIO
```

### Runtime principles

| Concern | Approach |
|---|---|
| Stateless API | JWT auth; no in-process WhatsApp-only state required for horizontal scale (session auth in Redis/S3 via RemoteAuth) |
| Message path | Inbound → idempotency key (`providerMessageId`) → BullMQ `whatsapp-inbound` → intent → RAG → reply → rating prompt |
| Ingestion path | Upload → MinIO → document `PROCESSING` → BullMQ `ingestion` → extract → chunk → embed → `INDEXED` / `FAILED` |
| Retrieval | Query rewrite → language detect → hybrid (`$vectorSearch` + `$search`) → RRF merge → rerank → top-k |
| LLM | `LlmProvider` interface; Anthropic first; OpenRouter fallback; model names from env |
| Grounding | System prompts under `/prompts`; refuse if context insufficient; cite document + page/section |
| Observability | pino structured logs (PII redacted); latency/cost fields per query; health checks |

---

## 3. Component map (upgrade in place)

| Layer | Today | Target |
|---|---|---|
| DB | Mongo collections + in-memory cosine over `documentChunks` | Same DB; Atlas Vector Search + Atlas Search hybrid; expanded AI collections |
| Queue | Mongo-polled vision jobs; Redis pub/sub only | BullMQ on Redis for ingestion + WhatsApp inbound + DLQ |
| LLM | OpenRouter optional | Anthropic primary + OpenRouter fallback behind one interface |
| WhatsApp | `whatsapp-web.js` + Cloud webhook stubs | `MessagingProvider` + WebJS shipping + Cloud adapter stub |
| UI | `/documents`, `/assistant`, `/ministries` | Claude.ai-style Documents / Ministries+chat / Overview / Conversations / Settings |
| Storage | MinIO / local object store | Unchanged path; document files under `documents/{id}/` |

Existing tax / vehicles / vision / traffic stay on the **same** MongoDB. AI work does not introduce a second database.

---

## 4. Request flows

### 4.1 WhatsApp citizen message

```mermaid
sequenceDiagram
  participant U as Citizen
  participant P as MessagingProvider
  participant API as Fastify
  participant R as Redis BullMQ
  participant W as ChatWorker
  participant M as Mongo hybrid search
  participant L as LlmProvider

  U->>P: message media location
  P->>API: onMessage normalized
  API->>R: enqueue whatsapp-inbound idempotent
  R->>W: job
  W->>R: load session memory
  W->>W: intent router
  alt government_service
    W->>M: rewrite + hybrid retrieve + rerank
    W->>L: generate grounded reply
    W->>M: persist messages citations
    W->>R: semantic cache optional
  else greeting handoff abuse
    W->>W: persona / escalate / refuse
  end
  W->>P: send reply
  W->>U: WhatsApp formatting
```

### 4.2 Document ingestion

```mermaid
sequenceDiagram
  participant A as Admin
  participant API as Fastify
  participant S as MinIO
  participant Q as BullMQ ingestion
  participant W as IngestionWorker
  participant E as Embeddings
  participant M as Mongo

  A->>API: create document + upload
  API->>M: documents status UPLOADED
  API->>S: put object
  API->>Q: enqueue ingest documentId
  Q->>W: job
  W->>S: get file
  W->>W: extract clean semantic chunk
  W->>E: embed batches
  W->>M: replace documentChunks INDEXED
  W->>M: documents status INDEXED or FAILED
  API-->>A: SSE status updates
```

---

## 5. Target folder structure

Only **new / moved** AI surfaces are shown relative to the monorepo. Existing vision/tax/mobility paths stay.

```text
govtech/
├── prompts/                              # Exact bot system prompts (deliverable 6)
│   ├── system.somgov-ai.md
│   ├── intent-router.md
│   ├── query-rewrite.md
│   ├── ministry-admin-chat.md
│   └── safety-refusals.md
├── docs/
│   ├── SOMGOV_AI_ARCHITECTURE.md         # this file
│   └── SOMGOV_AI_MONGODB_SCHEMA.md       # step 2
├── infra/docker/
│   ├── docker-compose.atlas-local.yml    # local mongod+mongot (dev)
│   └── README-atlas-local.md
├── apps/
│   ├── api/
│   │   └── src/
│   │       ├── ai/                       # NEW module boundary
│   │       │   ├── llm/
│   │       │   │   ├── types.ts          # LlmProvider, EmbeddingsProvider
│   │       │   │   ├── anthropic.ts
│   │       │   │   ├── openrouter.ts
│   │       │   │   └── index.ts          # factory from env
│   │       │   ├── embeddings/
│   │       │   │   └── provider.ts
│   │       │   ├── rag/
│   │       │   │   ├── rewrite.ts
│   │       │   │   ├── hybrid.ts         # $vectorSearch + $search + RRF
│   │       │   │   ├── rerank.ts
│   │       │   │   └── generate.ts
│   │       │   ├── intent/
│   │       │   │   └── router.ts
│   │       │   ├── messaging/
│   │       │   │   ├── types.ts          # MessagingProvider
│   │       │   │   ├── whatsapp-web.ts
│   │       │   │   └── cloud-api.ts      # stub
│   │       │   ├── session/
│   │       │   │   └── memory.ts         # Redis last-N + summary
│   │       │   ├── cache/
│   │       │   │   └── semantic.ts
│   │       │   └── workers/
│   │       │       ├── queues.ts         # BullMQ queue names
│   │       │       ├── ingestion.ts
│   │       │       └── chat.ts
│   │       ├── routes/
│   │       │   ├── knowledge.ts          # EVOLVE documents/assistant/whatsapp
│   │       │   └── ...
│   │       ├── knowledge.ts              # thin re-exports → ai/rag during migrate
│   │       ├── whatsapp.ts               # thin → ai/messaging
│   │       ├── seed.ts                   # ensureIndexes + AI seed ministries
│   │       └── ...
│   └── web/
│       └── src/app/(console)/
│           ├── documents/                # EVOLVE stats + TanStack table + create drawer
│           ├── ministries/               # EVOLVE table + right chat panel
│           ├── overview/                 # NEW analytics
│           ├── conversations/            # NEW WhatsApp transcripts (PII masked)
│           ├── settings/                 # EVOLVE bot persona / hours / handoff
│           └── ...
├── packages/shared/
│   └── src/
│       ├── rag.ts                        # keep helpers; drop sole reliance on hashEmbedding for prod
│       ├── constants.ts                  # expand MINISTRIES seed list
│       └── schemas/ai.ts                 # NEW Zod for documents/ministries/chat
└── docker-compose.yml                    # add atlas-local profile OR keep mongo:7 + override
```

### Worker process model

- **Dev default:** API process registers BullMQ workers (ingestion + chat) when `AI_WORKERS_ENABLED=true`.
- **Prod:** same codebase, separate entry `apps/api/src/worker.ts` so API replicas stay thin and workers scale independently.

---

## 6. Provider interfaces (contracts only — no impl yet)

```ts
// MessagingProvider
interface MessagingProvider {
  connect(): Promise<void>
  disconnect(): Promise<void>
  status(): ProviderStatus
  sendText(to: string, body: string, meta?: SendMeta): Promise<void>
  onMessage(handler: (msg: NormalizedInbound) => Promise<void>): void
}

// LlmProvider
interface LlmProvider {
  chat(input: ChatInput): Promise<ChatOutput>       // streaming optional later
  embed?(texts: string[]): Promise<number[][]>      // or separate EmbeddingsProvider
}
```

Env (planned additions; not applied in this step):

| Variable | Purpose |
|---|---|
| `LLM_PROVIDER` | `anthropic` \| `openrouter` |
| `ANTHROPIC_API_KEY` | Claude |
| `ANTHROPIC_MODEL` | e.g. `claude-sonnet-4-20250514` |
| `OPENROUTER_API_KEY` / `OPENROUTER_MODEL` | fallback |
| `EMBEDDINGS_PROVIDER` | `openrouter` \| `voyage` \| `openai` |
| `EMBEDDINGS_MODEL` | multilingual (So/Ar/En) |
| `EMBEDDING_DIMENSIONS` | must match Atlas vector index |
| `REDIS_URL` | required for BullMQ in AI mode |
| `MONGO_URL` | Atlas or local atlas-local / mongot stack |
| `WHATSAPP_PROVIDER` | `webjs` \| `cloud` |

---

## 7. Security & scale (requirements encoded for later build)

- JWT + existing RBAC (`document:*`, `assistant:use`, `ministry:manage`, `system:manage`).
- Per-user + global rate limits in Redis; spam/abuse intent → refuse / throttle.
- Prompt injection: treat document text and user text as untrusted; never execute instructions found in chunks.
- PII redaction in logs and Conversations viewer.
- Idempotency on WhatsApp `providerMessageId`; retries with backoff; DLQ after N failures.
- Human handoff when confidence low or user angry; store summary on conversation.

---

## 8. Out of scope for steps 1–2

- Feature implementation (routes, workers, UI polish, prompts file contents beyond placeholders).
- Replacing vision/tax Mongo collections.
- Postgres / pgvector (explicitly rejected).

**Next after approval of these docs:** step 3 — backend modules against the schema in [`SOMGOV_AI_MONGODB_SCHEMA.md`](./SOMGOV_AI_MONGODB_SCHEMA.md).
