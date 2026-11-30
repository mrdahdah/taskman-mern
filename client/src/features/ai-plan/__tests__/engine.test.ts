import { settings } from '@/features/ai-review/__tests__/fixtures';
import { defaultEngine, engineAvailability, resolveEngine } from '../lib/engine';

const withEngines = (engines: { ai: boolean; rules: boolean }) => {
  const base = settings();
  return settings({ plan: { ...base.plan, engines } });
};

describe('engineAvailability', () => {
  it('reads the server flags', () => {
    expect(engineAvailability(withEngines({ ai: false, rules: true }))).toMatchObject({ ai: false, rules: true, aiReason: 'off' });
  });

  it('reads an older server (no flags) as AI only, by the old rules', () => {
    expect(engineAvailability(settings())).toMatchObject({ ai: true, rules: false, aiReason: null });
    expect(engineAvailability(settings({ enabled: false }))).toMatchObject({ ai: false, rules: false, aiReason: 'off' });
    expect(engineAvailability(settings({ available: false }))).toMatchObject({ ai: false, aiReason: 'not_configured' });
    expect(engineAvailability(null)).toMatchObject({ ai: false, rules: false });
  });
});

describe('default and resolved engine', () => {
  it('defaults to AI, to rules when only rules can run, and to AI when nothing can', () => {
    expect(defaultEngine({ ai: true, rules: true })).toBe('ai');
    expect(defaultEngine({ ai: false, rules: true })).toBe('rules');
    expect(defaultEngine({ ai: false, rules: false })).toBe('ai');
  });

  it('keeps a choice that can run and replaces one that cannot', () => {
    expect(resolveEngine('rules', { ai: true, rules: true })).toBe('rules');
    expect(resolveEngine('ai', { ai: false, rules: true })).toBe('rules');
    expect(resolveEngine(null, { ai: true, rules: true })).toBe('ai');
  });
});
