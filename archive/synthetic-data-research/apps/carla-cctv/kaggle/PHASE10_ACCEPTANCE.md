# Phase 10 acceptance — end-to-end (simulated bridge → API → UI data)

**Mode:** `simulated` (no live CARLA frames). Verifies ingest, tax, RBAC, analytics, camera frame.

## Result

| Check | Status |
| --- | --- |
| `/health` | PASS |
| Seed 15 sim plates | PASS |
| Heartbeat + JPEG frame | PASS |
| Publish 15 ANPR events with correct PAID/UNPAID/EXPIRED/UNKNOWN | PASS |
| Reject `source!=simulated` | PASS |
| Auth required on events | PASS |
| Tax samples MOG-1024/2045/3108 | PASS |
| Analytics | PASS |
| Camera status + frame | PASS |
| PUBLIC denied `detection:read` | PASS |
| `establishesViolation: false` on all events | PASS |

Report: `apps/carla-cctv/out/phase10_e2e/phase10_report.json`

```bash
node apps/api/scripts/carla-e2e-verify.mjs
```

Dashboard: `http://localhost:3000/carla-cctv` (admin login).

## Live remaining

1. Kaggle bridge with `SOMGOV_API_URL` pointing at a public tunnel (not localhost).
2. Live RGB frames from CARLA heartbeat/events.
