import { barPercent, linePoints, minutesAgo, padSeries } from '../lib/chart';
import { deriveScanTools, scanToolVerdict } from '../lib/scans';

describe('chart helpers', () => {
  it('pads a short series on the left and keeps the newest values of a long one', () => {
    expect(padSeries([1, 2], 4)).toEqual([null, null, 1, 2]);
    expect(padSeries([1, 2, 3, 4, 5], 3)).toEqual([3, 4, 5]);
  });

  it('counts minutes back from the last slot', () => {
    expect(minutesAgo(14, 15)).toBe(0);
    expect(minutesAgo(0, 15)).toBe(14);
  });

  it('scales bars to the tallest one with a visible minimum', () => {
    expect(barPercent(10, 10)).toBe(100);
    expect(barPercent(1, 1000)).toBe(4);
    expect(barPercent(0, 10)).toBe(0);
    expect(barPercent(5, 0)).toBe(0);
  });

  it('draws one point per sample and skips nulls', () => {
    expect(linePoints([null, null], 100, 20)).toBe('');
    expect(linePoints([1, null, 3], 100, 20).split(' ')).toHaveLength(2);
  });
});

describe('scan tools', () => {
  const scan = (over = {}) => ({ label: 'x', high: 0, medium: 0, low: 0, info: 0, note: 'ok', ...over });

  it('lists every tool and marks a missing one as not measured', () => {
    const tools = deriveScanTools({ scans: { zap: scan({ medium: 2 }), docker: scan() }, audit: {} });
    expect(tools.map(t => t.id)).toEqual(['zap', 'semgrep', 'trivy', 'gitleaks', 'bandit', 'sonarqube', 'codeql', 'audit']);
    expect(tools.find(t => t.id === 'zap')?.result?.medium).toBe(2);
    expect(tools.find(t => t.id === 'trivy')?.result).not.toBeNull();
    expect(tools.find(t => t.id === 'semgrep')?.result).toBeNull();
    expect(tools.find(t => t.id === 'audit')?.result).toBeNull();
  });

  it('falls back to the production dependency audit for pnpm audit', () => {
    const tools = deriveScanTools({ scans: {}, audit: { prod: { critical: 1, high: 1, moderate: 3, low: 4 } } });
    expect(tools.find(t => t.id === 'audit')?.result).toMatchObject({ high: 2, medium: 3, low: 4 });
  });

  it('judges a tool by its findings', () => {
    expect(scanToolVerdict(null)).toBe('notMeasured');
    expect(scanToolVerdict(scan())).toBe('pass');
    expect(scanToolVerdict(scan({ medium: 1 }))).toBe('partial');
    expect(scanToolVerdict(scan({ high: 1 }))).toBe('fail');
  });
});
