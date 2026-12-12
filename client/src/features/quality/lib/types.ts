// Shapes of the two data sources of the quality page: the live GET /status endpoint and the generated evidence file.

export type Verdict = 'pass' | 'partial' | 'fail' | 'notMeasured';

export interface TestSuite { label: string; suites: number; tests: number; passed: number; failed: number }
export interface CoveragePackage { label: string; statements: number; branches: number; functions: number; lines: number }
export interface LintPackage { label: string; errors: number; warnings: number }
export interface AuditCounts { critical: number; high: number; moderate: number; low: number }
export interface LoadResult {
  tool: string; target: string; concurrency: number; durationSec: number; requests: number;
  p50Ms: number; p95Ms: number; errorRatePct: number; thresholdP95Ms: number;
}
export interface Attack { id: string; name: string; request: string; expected: string; actual: string; pass: boolean }
export interface ScanResult { label: string; high: number; medium: number; low: number; info: number; note: string }
export interface AccessibilityPage { score: number | null; violations: number | null }

export interface Evidence {
  generatedAt: string | null;
  commit: string | null;
  tests: Record<string, TestSuite>;
  coverage: Record<string, CoveragePackage>;
  lint: Record<string, LintPackage>;
  audit: { prod?: AuditCounts };
  load: LoadResult | null;
  headers: Record<string, boolean>;
  attacks: Attack[];
  scans: Record<string, ScanResult>;
  accessibility: Record<string, AccessibilityPage>;
}

export interface LiveStatus {
  /** starting = the instance that answered is still opening its first database connection (cold start) */
  status: 'ok' | 'degraded' | 'starting';
  version: string;
  region: string | null;
  runtime: string;
  startedAt: string;
  uptimeSeconds: number;
  database: { up: boolean; pingMs: number | null };
  requests: {
    windowSeconds: number; total: number; errors5xx: number; rateLimited429: number;
    p50Ms: number | null; p95Ms: number | null; perMinute: number[];
  };
  security: {
    helmet: boolean; cors: string; sessions: string; passwordHashing: string; twoFactor: boolean;
    loginLockout: { maxFailures: number; windowMinutes: number };
    rateLimits: { api: number; auth: number; sensitive: number; windowMinutes: number };
  };
  checkedAt: string;
}
