# MongoDB Atlas Local (Search + Vector Search)

SOMGOV AI hybrid retrieval needs `$vectorSearch` and `$search`. Plain `mongo:7` in the root [`docker-compose.yml`](../../docker-compose.yml) does **not** include `mongot`.

## Local (this folder)

```bash
docker compose -f infra/docker/docker-compose.atlas-local.yml up -d
```

Set in `.env`:

```env
MONGO_URL=mongodb://localhost:27017/somgov?directConnection=true
```

Image: `mongodb/mongodb-atlas-local:preview` — single-node replica set with `mongot` bundled. **Dev/CI only.**

After the API seeds `documentChunks`, create search indexes (Atlas UI equivalent via mongosh / driver `createSearchIndexes`) using the JSON in [`docs/SOMGOV_AI_MONGODB_SCHEMA.md`](../../docs/SOMGOV_AI_MONGODB_SCHEMA.md) §5.

## Production self-hosted (not Atlas)

| Item | Requirement |
|---|---|
| MongoDB | **Community Edition 8.3+** |
| Topology | **Replica set** (standalone unsupported) |
| Search binary | **`mongot`** — image `mongodb/mongodb-community-search` |
| DB user for mongot | Role **`searchCoordinator`** + password file |
| Client | App connects only to `mongod`; never to `mongot` directly |

Follow MongoDB docs: *Install or Uninstall mongot in a Docker Container* and *MongoDB Search Compatibility*.

## Production preferred

Use **MongoDB Atlas** with Atlas Search + Vector Search indexes named:

- `chunks_vector_idx`
- `chunks_text_idx`
- `documents_admin_idx`
