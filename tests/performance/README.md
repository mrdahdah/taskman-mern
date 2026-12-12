# Performance tests (ISO/IEC 25010 6.2 Performance efficiency)

`load-test.mjs` is a dependency-free Node load generator (keep-alive agents).

```bash
pnpm test:perf                                   # 50 connections x 30 s on /api/health and /api/status of production
node tests/performance/load-test.mjs --base http://localhost:5000 --connections 20 --duration 10
```

Options: `--base`, `--connections` (env `LOAD_CONNECTIONS`), `--duration` seconds (env `LOAD_DURATION`), `--paths a,b`.

## Thresholds (from the course guide)

| Metric | Threshold |
|---|---|
| p95 latency | < 500 ms |
| Error rate | < 1% |

The script exits with code 1 when a threshold is missed. Errors are network failures, 5xx and 429.

## Outputs

- `tests/reports/performance.json` (machine readable, read by the evidence collector)
- `docs/evidence/performance/load-<date>.md` (human readable)

Numbers are never edited by hand. Run against the production deployment only at a moderate load; it is shared infrastructure.
