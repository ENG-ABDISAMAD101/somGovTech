# SOMGOV AI — MongoDB collections, indexes & migration (Step 2)

**Database:** single MongoDB database `somgov` (same as tax/vehicles/vision).  
**Search:** Atlas Vector Search + Atlas Search (hybrid + RRF). No pgvector.  
**Queues / cache / session memory:** Redis + BullMQ only (not Mongo).

---

## 1. Design rules

1. String `_id` continues (existing seed style); new docs use `crypto.randomUUID()` or prefixed ids (`doc-…`, `chunk-…`).
2. All AI timestamps are ISO-8601 strings **or** BSON `Date` — **standardize new AI fields to BSON `Date`** for TTL indexes; migrate old ISO strings on read/write.
3. Embedding vectors live on `documentChunks.embedding` as `number[]` (dense). Dimension = `EMBEDDING_DIMENSIONS` (default **1024**; must match Atlas vector index).
4. Chunks are the retrieval unit; documents are the admin/upload unit. Never retrieve from non-`INDEXED` chunks.
5. Pagination for admin tables: cursor on `(sortField, _id)` — not `skip` for large sets.
6. BullMQ owns job durability; Mongo stores **user-visible** status on `documents` / `conversations` only.

---

## 2. Collection inventory (AI + shared)

### 2.1 Keep as-is (non-AI domain)

`users`, `roles`, `permissions`, `vehicleOwners`, `vehicles`, `vehicleLicenses`, `taxAssessments`, `taxPayments`, `cameras`, `cameraDetections`, `plateDetections`, `checkpoints`, `inspections`, `trafficEvents`, `roadSegments`, `trafficObservations`, `visionScenes`, `visionJobs`, `notifications`, `complaints`, `departments` (extend lightly if needed).

### 2.2 Evolve / add (AI)

| Collection | Action |
|---|---|
| `ministries` | Evolve — editable admin records, stats denorm optional |
| `documents` | Evolve — full ingestion lifecycle + file metadata |
| `documentChunks` | Evolve — vector + filter fields for Atlas |
| `conversations` | Evolve — WhatsApp + admin chat |
| `messages` | Evolve — citations, ratings, provider ids |
| `chatFeedback` | **New** — 👍/👎 with reasons |
| `whatsappAccounts` | **New** — multi-number + QR/session meta |
| `botSettings` | **New** (or evolve `settings`) — persona, hours, fallback |
| `queryAnalytics` | **New** — daily rollups / unanswered |
| `auditLogs` | Keep — AI actions write here |
| `aiSchemaMigrations` | **New** — applied migration versions |

---

## 3. Document shapes

### 3.1 `ministries`

```ts
{
  _id: string                    // e.g. "min-finance"
  name: string
  nameSo: string
  nameAr?: string
  slug: string                   // unique
  logoKey?: string               // MinIO key
  status: "active" | "inactive"
  description?: string
  officialContact?: { phone?: string; email?: string; url?: string }
  // denormalized counters (updated by workers; optional)
  stats?: {
    documentCount: number
    chunkCount: number
    queryCount: number
    satisfactionPct: number | null
  }
  createdAt: Date
  updatedAt: Date
  source: "live" | "simulated" | "recorded"
}
```

**Seed list (editable by admin):** Finance; Interior (Federal Affairs & Reconciliation); Transport & Civil Aviation; Justice; Health; Education; Foreign Affairs; Commerce & Industry; Labour & Social Affairs; Energy & Water; Communications & Technology; Women & Human Rights; Agriculture; Fisheries & Marine Resources; Public Works; Defence; Planning & Investment; Religious Affairs; Youth & Sports; Banadir Regional Administration; plus existing `min-general`.

### 3.2 `documents`

```ts
{
  _id: string
  title: string
  ministryId: string
  departmentId?: string
  language: "so" | "en" | "ar" | "mixed"
  categoryTags: string[]
  access: "public" | "internal" | "restricted"
  status: "UPLOADED" | "PROCESSING" | "INDEXED" | "FAILED"
  file: {
    key: string                  // MinIO
    originalName: string
    contentType: string
    byteSize: number
    ext: string                  // pdf|docx|txt|md|csv|png|jpg|...
    checksumSha256?: string
  }
  pages?: number
  chunkCount: number
  version: number                // increments on replace-file
  processing: {
    jobId?: string               // BullMQ job id
    progressPct: number          // 0..100
    message?: string
    error?: string
    startedAt?: Date
    finishedAt?: Date
  }
  uploadedBy: string             // userId
  createdAt: Date
  updatedAt: Date
  indexedAt?: Date
  source: "live" | "simulated" | "recorded"
  // legacy fields tolerated during migration:
  // category, description, r2Key, processingStatus
}
```

### 3.3 `documentChunks` (retrieval unit)

```ts
{
  _id: string
  documentId: string
  documentTitle: string          // denorm for citations
  ministryId: string
  departmentId?: string
  access: "public" | "internal" | "restricted"
  language: "so" | "en" | "ar" | "mixed"
  status: "INDEXED" | "STALE" | "DELETED"   // only INDEXED is searchable
  version: number                // matches documents.version
  section: string                // heading path
  page?: number
  chunkIndex: number
  text: string
  tokenEstimate?: number
  embedding: number[]            // length === EMBEDDING_DIMENSIONS
  embeddingModel: string
  headingPath?: string[]
  hasTable?: boolean
  createdAt: Date
  updatedAt: Date
  source: "live" | "simulated" | "recorded"
}
```

**Invariant:** On re-index, mark old chunks `STALE`/`DELETED` then insert new `INDEXED` rows (or delete + insert in one job with the same `documentId` + `version`).

### 3.4 `conversations`

```ts
{
  _id: string
  channel: "whatsapp" | "admin" | "public"
  ministryId?: string            // null = auto / multi until resolved
  ministryScope: "single" | "global"
  externalUserKey?: string       // e.g. WhatsApp wa_id (hashed in analytics views)
  externalUserKeyHash?: string   // for lookup without storing raw in analytics
  language?: "so" | "en" | "ar" | "mixed"
  handoffState: "none" | "queued" | "claimed" | "closed"
  handoffSummary?: string
  rating?: "up" | "down" | null
  messageCount: number
  lastMessageAt: Date
  createdAt: Date
  updatedAt: Date
  createdByUserId?: string       // admin chat
  whatsappAccountId?: string
  meta?: Record<string, unknown>
}
```

### 3.5 `messages`

```ts
{
  _id: string
  conversationId: string
  role: "user" | "assistant" | "system" | "agent"
  text: string
  textRedacted?: string          // for admin transcript viewer
  language?: string
  intent?: string                // greeting|service|status|complaint|off_topic|abuse|handoff
  citations?: Array<{
    documentId: string
    documentTitle: string
    section: string
    page?: number
    chunkId: string
    ministryId: string
  }>
  providerMessageId?: string     // WhatsApp id — unique sparse
  clientMessageId?: string
  model?: string
  tokenUsage?: { input: number; output: number }
  latencyMs?: number
  confidence?: number
  at: Date
  expireAt?: Date                // optional retention TTL
}
```

### 3.6 `chatFeedback` (new)

```ts
{
  _id: string
  conversationId: string
  messageId: string
  rating: "up" | "down"
  reason?: string
  channel: "whatsapp" | "admin" | "public"
  ministryId?: string
  createdAt: Date
}
```

### 3.7 `whatsappAccounts` (new)

```ts
{
  _id: string
  label: string
  provider: "webjs" | "cloud"
  phoneE164?: string
  status: "disconnected" | "qr" | "connected" | "error"
  lastError?: string
  sessionBackend: "local" | "remote-redis" | "remote-s3"
  remoteAuthBucket?: string
  cloud?: {
    phoneNumberId?: string
    // secrets stay in env / secret manager — not in Mongo
  }
  createdAt: Date
  updatedAt: Date
}
```

### 3.8 `botSettings` (new; `_id: "default"`)

```ts
{
  _id: "default"
  persona: string
  welcomeMessage: { so: string; en: string; ar: string }
  workingHours: { timezone: string; windows: Array<{ days: number[]; start: string; end: string }> }
  fallbackText: { so: string; en: string; ar: string }
  escalationPhone: string
  ratingPromptEnabled: boolean
  updatedAt: Date
  updatedBy?: string
}
```

### 3.9 `queryAnalytics` (new)

Daily buckets for Overview page:

```ts
{
  _id: string                    // e.g. "2026-12-17"
  day: Date                      // UTC midnight
  queries: number
  byLanguage: Record<string, number>
  byMinistry: Record<string, number>
  unanswered: number
  thumbsUp: number
  thumbsDown: number
  topQuestions: Array<{ q: string; count: number }>
  updatedAt: Date
}
```

### 3.10 `aiSchemaMigrations` (new)

```ts
{
  _id: string                    // migration id e.g. "20261217_ai_v1"
  appliedAt: Date
  notes?: string
}
```

---

## 4. Classic MongoDB indexes

Applied via evolved `ensureIndexes` in [`apps/api/src/seed.ts`](../apps/api/src/seed.ts) (implementation later).

### ministries

| Name | Keys | Options |
|---|---|---|
| `ministries_slug_uq` | `{ slug: 1 }` | unique |
| `ministries_status` | `{ status: 1, name: 1 }` | |

### documents

| Name | Keys | Options |
|---|---|---|
| `documents_ministry_status_updated` | `{ ministryId: 1, status: 1, updatedAt: -1 }` | table filters |
| `documents_status_updated` | `{ status: 1, updatedAt: -1 }` | stats / processing |
| `documents_uploadedBy_created` | `{ uploadedBy: 1, createdAt: -1 }` | |
| `documents_language_filetype` | `{ language: 1, "file.ext": 1, createdAt: -1 }` | |
| `documents_title_text` | `{ title: "text", categoryTags: "text" }` | **fallback only** if Atlas Search unavailable; prefer Atlas Search index below |

### documentChunks

| Name | Keys | Options |
|---|---|---|
| `chunks_doc_version` | `{ documentId: 1, version: 1, chunkIndex: 1 }` | unique |
| `chunks_ministry_status` | `{ ministryId: 1, status: 1 }` | prefilter |
| `chunks_status_language` | `{ status: 1, language: 1 }` | |
| `chunks_document_status` | `{ documentId: 1, status: 1 }` | reindex cleanup |

### conversations

| Name | Keys | Options |
|---|---|---|
| `conv_channel_last` | `{ channel: 1, lastMessageAt: -1 }` | |
| `conv_ministry_last` | `{ ministryId: 1, lastMessageAt: -1 }` | |
| `conv_external_account` | `{ whatsappAccountId: 1, externalUserKey: 1, lastMessageAt: -1 }` | sparse |
| `conv_handoff` | `{ handoffState: 1, updatedAt: -1 }` | |

### messages

| Name | Keys | Options |
|---|---|---|
| `msg_conversation_at` | `{ conversationId: 1, at: 1 }` | |
| `msg_provider_uq` | `{ providerMessageId: 1 }` | unique, sparse — **idempotency** |
| `msg_expire_ttl` | `{ expireAt: 1 }` | TTL `expireAfterSeconds: 0` (keep existing) |

### chatFeedback

| Name | Keys | Options |
|---|---|---|
| `feedback_message_uq` | `{ messageId: 1 }` | unique |
| `feedback_ministry_created` | `{ ministryId: 1, createdAt: -1 }` | |

### whatsappAccounts

| Name | Keys | Options |
|---|---|---|
| `wa_provider_status` | `{ provider: 1, status: 1 }` | |

### queryAnalytics

| Name | Keys | Options |
|---|---|---|
| `analytics_day_uq` | `{ day: 1 }` | unique |

### Redis session keys (not Mongo)

| Key pattern | TTL | Purpose |
|---|---|---|
| `ai:session:{conversationId}` | 24h sliding | last N turns + summary |
| `ai:rate:user:{key}` | window | per-user rate limit |
| `ai:rate:global` | window | global limit |
| `ai:cache:qa:{hash}` | 1–7d | semantic Q&A cache |
| `bull:*` | BullMQ | queues |

---

## 5. Atlas Search + Vector Search index definitions

Create on collection **`documentChunks`**.  
Database: **`somgov`**.  
**Filter fields required:** `ministryId`, `documentId`, `language`, `status`.

> Set `numDimensions` to the same value as `EMBEDDING_DIMENSIONS` (default **1024**). Changing the embedding model requires a new vector index + full re-embed.

### 5.1 Vector Search index — `chunks_vector_idx`

Atlas UI → Collection `documentChunks` → Search Indexes → **JSON Editor** → Vector Search:

```json
{
  "name": "chunks_vector_idx",
  "type": "vectorSearch",
  "definition": {
    "fields": [
      {
        "type": "vector",
        "path": "embedding",
        "numDimensions": 1024,
        "similarity": "cosine"
      },
      { "type": "filter", "path": "ministryId" },
      { "type": "filter", "path": "documentId" },
      { "type": "filter", "path": "language" },
      { "type": "filter", "path": "status" },
      { "type": "filter", "path": "access" },
      { "type": "filter", "path": "version" }
    ]
  }
}
```

**Query shape (later impl):**

```js
{
  $vectorSearch: {
    index: "chunks_vector_idx",
    path: "embedding",
    queryVector: /* embedding of rewritten query */,
    numCandidates: 200,
    limit: 40,
    filter: {
      status: "INDEXED",
      // ministryId / language when intent is clear
    }
  }
}
```

### 5.2 Atlas Search (keyword) index — `chunks_text_idx`

```json
{
  "name": "chunks_text_idx",
  "type": "search",
  "definition": {
    "mappings": {
      "dynamic": false,
      "fields": {
        "text": {
          "type": "string",
          "analyzer": "lucene.standard",
          "multi": {
            "keyword": {
              "type": "string",
              "analyzer": "lucene.keyword"
            }
          }
        },
        "documentTitle": { "type": "string", "analyzer": "lucene.standard" },
        "section": { "type": "string", "analyzer": "lucene.standard" },
        "ministryId": { "type": "token" },
        "documentId": { "type": "token" },
        "language": { "type": "token" },
        "status": { "type": "token" },
        "access": { "type": "token" },
        "page": { "type": "number" },
        "version": { "type": "number" }
      }
    }
  }
}
```

**Query shape (later impl):**

```js
{
  $search: {
    index: "chunks_text_idx",
    compound: {
      must: [
        { text: { query: "<rewritten query>", path: ["text", "documentTitle", "section"] } }
      ],
      filter: [
        { equals: { path: "status", value: "INDEXED" } }
        // optional equals on ministryId, language
      ]
    }
  }
}
```

### 5.3 Hybrid merge — Reciprocal Rank Fusion (RRF)

After fetching top‑N from vector and top‑N from keyword:

\[
\mathrm{score}(d) = \sum_{r \in R} \frac{1}{k + \mathrm{rank}_r(d)}
\]

- Default \(k = 60\)
- Then optional LLM or cross-encoder **rerank** over top 20 → final top‑k (4–8) context chunks

### 5.4 Documents admin search index — `documents_admin_idx` (optional but planned)

For the Documents toolbar (title / ministry / content proxy via title+tags):

```json
{
  "name": "documents_admin_idx",
  "type": "search",
  "definition": {
    "mappings": {
      "dynamic": false,
      "fields": {
        "title": { "type": "string", "analyzer": "lucene.standard" },
        "categoryTags": { "type": "string", "analyzer": "lucene.standard" },
        "ministryId": { "type": "token" },
        "status": { "type": "token" },
        "language": { "type": "token" },
        "file.ext": { "type": "token" },
        "uploadedBy": { "type": "token" },
        "createdAt": { "type": "date" },
        "updatedAt": { "type": "date" }
      }
    }
  }
}
```

---

## 6. Atlas vs self-hosted MongoDB

### 6.1 Preferred: MongoDB Atlas

- Cluster M10+ recommended for Search (follow current Atlas Search tier docs).
- Create the three indexes above in Atlas UI or via `createSearchIndex` / Atlas Admin API.
- App `MONGO_URL` = Atlas SRV connection string.
- No `mongot` process to operate.

### 6.2 Self-hosted / local: exact requirements

As of MongoDB’s **self-managed Search / Vector Search** docs:

| Requirement | Value |
|---|---|
| MongoDB Community | **8.3+** |
| Search process | **`mongot`** (`mongodb/mongodb-community-search`) |
| Topology | **Replica set required** (standalone `mongod` is **not** supported) |
| Auth for mongot | User with **`searchCoordinator`** role + password file |
| Client API | Same `$search` / `$vectorSearch` stages via `mongod` |

**Local development (recommended):** single image that bundles `mongod` + `mongot`:

- Image: `mongodb/mongodb-atlas-local:preview` (pin a version tag in CI when available)
- Compose file: [`infra/docker/docker-compose.atlas-local.yml`](../infra/docker/docker-compose.atlas-local.yml)
- **Not for production.**

**Production self-hosted:** deploy `mongodb/mongodb-community-server:8.3+` as a replica set + `mongodb/mongodb-community-search` (`mongot`) on a shared Docker network, with keyfile auth and `searchCoordinator` user. See MongoDB docs: *Install mongot in a Docker Container*.

**Current repo default** [`docker-compose.yml`](../docker-compose.yml) uses `mongo:7` **without** mongot — insufficient for hybrid RAG. Local AI work must use the atlas-local profile (or Atlas cloud).

---

## 7. Migration plan

### Phase A — Schema freeze & versioning

1. Add `aiSchemaMigrations` collection.
2. Record migration id `20261217_ai_v1` when indexes/backfills complete.
3. Expand Zod schemas in `packages/shared` (code in step 3).

### Phase B — Field backfill (non-destructive)

Run once against existing data:

| Collection | Backfill |
|---|---|
| `ministries` | `status: "active"`, `createdAt`/`updatedAt`, empty `stats` |
| `documents` | Map legacy `processingStatus` → `status`; set `language: "mixed"` if missing; `chunkCount` from chunk count; `version: 1`; synthesize `file` from `r2Key` if present |
| `documentChunks` | `status: "INDEXED"` for current rows; `language` from parent doc; `version: 1`; `chunkIndex` from existing order; keep `embedding` until re-embed |
| `conversations` / `messages` | Parse ISO `at`/`createdAt` → Date where needed; set defaults for `handoffState`, `messageCount` |

**Do not delete** legacy fields until one release after cutover.

### Phase C — Classic indexes

Apply all indexes in §4 via `ensureIndexes` (idempotent `createIndex`).

### Phase D — Search indexes

1. On Atlas (or atlas-local): create `chunks_vector_idx`, `chunks_text_idx`, `documents_admin_idx`.
2. Wait until indexes report **READY**.
3. Verify with a smoke aggregation in mongosh.

### Phase E — Re-embed

1. Set `EMBEDDINGS_MODEL` + `EMBEDDING_DIMENSIONS`.
2. BullMQ job `reembed-all` (or per-document): rewrite `embedding` + `embeddingModel`; leave `local-hash` embeddings non-searchable (`status: "STALE"`) until done.
3. Only after re-embed: switch `retrieve()` from in-memory cosine to hybrid RRF.

### Phase F — Cutover

1. Feature flag `AI_HYBRID_RETRIEVAL=true`.
2. Dual-run metrics: compare old vs new citation sets on golden questions (Sayidka/finance seeds).
3. Remove in-memory full-collection scan path once stable.
4. Enable BullMQ ingestion for new uploads; disable sync embed-in-request path.

### Phase G — Retention

- Optional `messages.expireAt` + existing TTL.
- Conversations viewer always serves `textRedacted` when available.

---

## 8. Cursor pagination (admin tables)

Example documents list:

```js
// first page
find(filter).sort({ updatedAt: -1, _id: -1 }).limit(50)

// next page cursor = { u: last.updatedAt, id: last._id }
find({
  ...filter,
  $or: [
    { updatedAt: { $lt: cursor.u } },
    { updatedAt: cursor.u, _id: { $lt: cursor.id } }
  ]
}).sort({ updatedAt: -1, _id: -1 }).limit(50)
```

---

## 9. Compatibility notes with current code

| Current | Target |
|---|---|
| [`knowledge.ts` `retrieve`](../apps/api/src/knowledge.ts) loads all chunks for a ministry into memory | `$vectorSearch` + `$search` + RRF |
| `hashEmbedding` / `embeddingModel: "local-hash"` | Real embeddings; hash only as last-resort offline test fixture |
| `documents` without file lifecycle | Full `UPLOADED→PROCESSING→INDEXED/FAILED` |
| WhatsApp session on disk `data/whatsapp-session` | Still OK for LocalAuth; RemoteAuth → Redis/S3 documented in architecture |
| `mongo:7` in compose | Replace with Atlas or atlas-local 8.3+/mongot for AI features |

---

## 10. Acceptance checklist for step 2

- [x] Architecture + folder structure documented
- [x] All AI collections specified
- [x] Classic indexes specified
- [x] Atlas Vector + Search JSON definitions with required filters
- [x] Hybrid RRF described
- [x] Self-hosted mongot / 8.3+ requirements stated
- [x] Local docker-compose for atlas-local provided under `infra/docker/`
- [x] Migration phases ordered without writing feature code
