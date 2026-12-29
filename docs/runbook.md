# Runbook

1. Copy `.env.example` → `.env`.
2. `pnpm install`
3. Start API then web (or `docker compose up` when Docker is installed).
4. Sign in as `super@somgov.so` (local demo password is in the README; the shared Atlas database uses the private seed password).
5. Open **Demo mode** for the connected walkthrough.
6. Checkpoint officer: `checkpoint@somgov.so`. Traffic: `traffic@somgov.so`.
7. WhatsApp is archived and not part of the active app.
8. Add `OPENROUTER_API_KEY` later for LLM wording; retrieval stays grounded either way.
9. Backup: `POST /system/backup` (super admin). Files land in `data/backups`.
10. Camera outages and low OCR stay visible; they do not invent matches.
