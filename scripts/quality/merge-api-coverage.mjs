// Merges the API's unit and integration coverage (services/api/coverage-unit and coverage-int, raw istanbul JSON)
// into services/api/coverage: coverage-summary.json (read by the evidence collector) and lcov.info (SonarQube).
// The two suites run in separate Jest processes: in one process their projects interfered with each other.
// Usage: node scripts/quality/merge-api-coverage.mjs   (prints the merged totals as JSON)
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const API_DIR = path.join(ROOT, 'services/api');

export const mergeApiCoverage = () => {
  // istanbul ships with Jest: resolve it through jest -> @jest/reporters (pnpm does not hoist it)
  const fromApi = createRequire(path.join(API_DIR, 'package.json'));
  const fromJest = createRequire(fromApi.resolve('jest/package.json'));
  const fromReporters = createRequire(fromJest.resolve('@jest/reporters/package.json'));
  const libCoverage = fromReporters('istanbul-lib-coverage');
  const libReport = fromReporters('istanbul-lib-report');
  const reports = fromReporters('istanbul-reports');

  const map = libCoverage.createCoverageMap({});
  const used = [];
  for (const dir of ['coverage-unit', 'coverage-int']) {
    const file = path.join(API_DIR, dir, 'coverage-final.json');
    if (fs.existsSync(file)) { map.merge(JSON.parse(fs.readFileSync(file, 'utf8'))); used.push(dir); }
  }
  if (used.length === 0) throw new Error('no raw coverage found (coverage-unit / coverage-int)');

  const out = path.join(API_DIR, 'coverage');
  fs.rmSync(out, { recursive: true, force: true });
  const context = libReport.createContext({ dir: out, coverageMap: map });
  for (const name of ['json-summary', 'lcovonly']) reports.create(name).execute(context);
  const total = map.getCoverageSummary().toJSON();
  return { sources: used, statements: total.statements.pct, branches: total.branches.pct, functions: total.functions.pct, lines: total.lines.pct };
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(mergeApiCoverage(), null, 2));
}
