# Phase 9 acceptance — multi-vehicle + dedupe + latency

## Offline (completed) — mode: `simulated`

| Check | Result |
| --- | --- |
| EventDeduper cooldown | PASS |
| OCR latency bench (CPU) | recorded in report (p50 ~3 s on CPU — not a T4 FPS claim) |
| Multi 8-plate OCR | 7/8 exact |
| Multi 15-plate OCR | 14/15 exact |
| Overall offline gate | **PASSED** |

Report: `apps/carla-cctv/out/phase9_bench/phase9_report.json`

```bash
apps/carla-cctv/.venv310/Scripts/python.exe apps/carla-cctv/scripts/phase9_bench.py
```

## Live T4 (deferred)

Run after `RESTART.md`:

```bash
python /kaggle/working/phase9_bench_live.py
```

Do **not** claim real-time FPS until that live report exists.
