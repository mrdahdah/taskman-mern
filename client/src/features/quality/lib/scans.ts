import type { Evidence, ScanResult, Verdict } from './types';

export const SCAN_TOOLS = [
  { id: 'zap', label: 'OWASP ZAP', keys: ['zap', 'owasp-zap', 'owaspZap'] },
  { id: 'semgrep', label: 'Semgrep', keys: ['semgrep'] },
  { id: 'trivy', label: 'Trivy', keys: ['trivy', 'docker'] },
  { id: 'gitleaks', label: 'Gitleaks', keys: ['gitleaks'] },
  { id: 'bandit', label: 'Bandit', keys: ['bandit'] },
  { id: 'sonarqube', label: 'SonarQube', keys: ['sonarqube', 'sonar'] },
  { id: 'codeql', label: 'CodeQL', keys: ['codeql'] },
  { id: 'audit', label: 'pnpm audit', keys: ['audit', 'pnpm-audit', 'pnpmAudit'] },
] as const;
export type ScanToolId = (typeof SCAN_TOOLS)[number]['id'];

export interface ScanTool { id: ScanToolId; label: string; result: ScanResult | null }

/** One card per known scanner. A scanner the evidence file does not mention has `result: null` (NOT MEASURED). */
export const deriveScanTools = (e: Pick<Evidence, 'scans' | 'audit'>): ScanTool[] =>
  SCAN_TOOLS.map(tool => {
    const key = tool.keys.find(k => k in e.scans);
    let result: ScanResult | null = key ? e.scans[key] : null;
    if (!result && tool.id === 'audit' && e.audit.prod) {
      const { critical, high, moderate, low } = e.audit.prod;
      result = { label: tool.label, high: critical + high, medium: moderate, low, info: 0, note: '' };
    }
    return { id: tool.id, label: tool.label, result };
  });

/** High findings fail, medium findings are partial, a clean scan passes, no data is not measured. */
export const scanToolVerdict = (result: ScanResult | null): Verdict => {
  if (!result) return 'notMeasured';
  if (result.high > 0) return 'fail';
  return result.medium > 0 ? 'partial' : 'pass';
};
