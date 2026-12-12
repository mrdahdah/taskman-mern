# Evidence index

Every file here comes from a real run. Nothing is typed by hand; a result that failed stays as FAIL.
Dates are the day the command was run (file names carry the date). Run all commands from the repository root.

| Folder / file | Produced by | ISO/IEC 25010 | Date |
|---|---|---|---|
| `security/attack-demo-<date>.md` | `pnpm attack:demo` (wraps `node scripts/quality/attack-demo.mjs`) | 6.6 Security | 2026-12-12 |
| `security/zap-web-report.{html,json,md}` | `pnpm scan:zap` (OWASP ZAP baseline, passive, Docker) | 6.6 Security | see file header |
| `security/zap-api-report.{html,json,md}` | `powershell -NoProfile -ExecutionPolicy Bypass -File tests/security/zap-scan.ps1 -Mode api` (or `-Mode api-plan`, plan in `tests/security/zap-api-plan.yaml`) | 6.6 Security | only if run |
| `performance/load-<date>.md` | `pnpm test:perf` (`tests/performance/load-test.mjs`, 50 connections x 30 s) | 6.2 Performance efficiency | 2026-12-12 |
| `tests/reports/performance.json` | same command | 6.2 | 2026-12-12 |
| `tests/reports/e2e.json`, `client/playwright-report/` | `pnpm --filter client test:e2e:public` (Playwright, `E2E_BASE_URL` default production) | 6.1, 6.4, 6.6 | 2026-12-12 |
| `tests/reports/a11y.json`, `scripts/quality/a11y.json` | the accessibility spec of the same Playwright run (axe wcag2a, wcag2aa, wcag21aa on `/`, `/login`, `/signup`, `/quality`) | 6.4 Usability | 2026-12-12 |
| `evidence/security/<date>/` (repo root) | dependency, container and static scans: `pnpm audit`, Trivy, Semgrep, Bandit (`*.log`, `*.json`) | 6.6 Security | 2026-12-12 |
| `scripts/quality/scans/*.json` | scan summaries merged by `pnpm quality:evidence` | 6.6 | see file |
| Coverage (`services/api/coverage`, `client/coverage`) | `pnpm test:coverage` (API unit + integration, client Jest) | 6.1, 6.5 Maintainability | on demand |

## Commands

```bash
pnpm test              # unit tests, server and client
pnpm test:int          # API integration tests (needs MongoDB)
pnpm test:e2e          # all Playwright specs (authenticated journey needs E2E_EMAIL and E2E_PASSWORD)
pnpm test:coverage     # combined coverage
pnpm test:perf         # load test
pnpm attack:demo       # scripted attacks, writes docs/evidence/security/attack-demo-<date>.md
pnpm scan:zap          # ZAP baseline via Docker
pnpm quality:evidence  # merge everything into the data behind /quality
```

The authenticated journey (`client/e2e/auth-journey.spec.ts`) is skipped, with a reason, unless `E2E_EMAIL` and `E2E_PASSWORD` are set. Credentials are never stored in the repository.
