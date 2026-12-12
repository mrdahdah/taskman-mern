import { isExcludedPath, isMetricsEnabled, routeLabel } from '../utils/metrics.js';
import { isAnalyzerUrlAllowed, isClusterInternalHost } from '../utils/ai/plan/config.js';

describe('metrics helpers', () => {
  it('is enabled only by METRICS_ENABLED=true', () => {
    expect(isMetricsEnabled({})).toBe(false);
    expect(isMetricsEnabled({ METRICS_ENABLED: 'false' })).toBe(false);
    expect(isMetricsEnabled({ METRICS_ENABLED: 'true' })).toBe(true);
    expect(isMetricsEnabled({ METRICS_ENABLED: ' TRUE ' })).toBe(true);
  });

  it('labels routes by pattern, never by raw url', () => {
    expect(routeLabel('/api/workspaces', '/:slug/tasks/:id')).toBe('/api/workspaces/:slug/tasks/:id');
    expect(routeLabel('/api/tasks', '/')).toBe('/api/tasks');
    expect(routeLabel('', '/metrics')).toBe('/metrics');
    expect(routeLabel('/api', undefined)).toBe('unmatched');
    expect(routeLabel('/api', /regex/)).toBe('unmatched');
  });

  it('excludes the scrape and the probes', () => {
    expect(isExcludedPath('/metrics')).toBe(true);
    expect(isExcludedPath('/api/health')).toBe(true);
    expect(isExcludedPath('/api/health/ready')).toBe(true);
    expect(isExcludedPath('/api/healthy')).toBe(false);
    expect(isExcludedPath('/api/tasks')).toBe(false);
  });
});

describe('analyzer url in production', () => {
  it('detects cluster-internal hosts', () => {
    expect(isClusterInternalHost('taskman-analyzer')).toBe(true);
    expect(isClusterInternalHost('taskman-analyzer.ns.svc')).toBe(true);
    expect(isClusterInternalHost('taskman-analyzer.ns.svc.cluster.local')).toBe(true);
    expect(isClusterInternalHost('analyzer.example.com')).toBe(false);
    expect(isClusterInternalHost('10.0.0.5')).toBe(false);
  });

  it('allows http for cluster-internal hosts only', () => {
    expect(isAnalyzerUrlAllowed('http://taskman-analyzer:8000', 'production')).toBe(true);
    expect(isAnalyzerUrlAllowed('http://taskman-analyzer.app.svc.cluster.local:8000', 'production')).toBe(true);
    expect(isAnalyzerUrlAllowed('http://analyzer.example.com', 'production')).toBe(false);
    expect(isAnalyzerUrlAllowed('http://127.0.0.1:8000', 'production')).toBe(false);
    expect(isAnalyzerUrlAllowed('http://localhost:8000', 'production')).toBe(false);
  });
});
