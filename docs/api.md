# API runbook

- Health: `GET /health`
- Auth: `POST /auth/login` → Bearer token. MFA via `/auth/mfa/*`.
- Vehicles: `/vehicles`, `/vehicles/lookup?plate=`, `/vehicles/:id/trace`
- Tax: `/tax/assessments`, `/tax/payments`, receipt PDF at `/tax/payments/:id/receipt`
- Mobility: `/cameras`, `/checkpoints/:id/workspace`, `/detections/ingest`, `/traffic/*`
- Knowledge: `/documents`, `/assistant/chat`, `/whatsapp/*`, `/public/*`
- Demo: `POST /demo/run`

All mutating inputs are Zod-validated. Forbidden roles receive `403`.
