import { contentHashOf, planCacheKey, type PlanCacheInput } from '../utils/ai/plan/planCache.js';

const base: PlanCacheInput = {
  contentHash: contentHashOf('Build a booking app.\nUsers sign in.'),
  options: {
    projectName: 'Booking', projectKey: 'BOOK', sprintLengthWeeks: 2, startDate: '2026-11-09',
    teamSize: 4, extraInstructions: '', language: 'en',
  },
  model: 'gpt-5-mini',
  analyzer: 'documind',
  truncated: false,
};

describe('plan cache', () => {
  it('hashes the same text the same way, whatever the line endings or normalisation', () => {
    expect(contentHashOf('Build a booking app.\r\nUsers sign in.\n')).toBe(base.contentHash);
    expect(contentHashOf('Café')).toBe(contentHashOf('Café'));
    expect(base.contentHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('gives a different hash to different text', () => {
    expect(contentHashOf('Build a booking app.\nUsers sign up.')).not.toBe(base.contentHash);
  });

  it('keeps the key stable for identical input and ignores cosmetic differences', () => {
    expect(planCacheKey(base)).toBe(planCacheKey({ ...base, options: { ...base.options, projectKey: 'book', projectName: ' Booking ' } }));
  });

  it.each([
    ['text', { contentHash: contentHashOf('Other document') }],
    ['model', { model: 'claude-sonnet-5-5' }],
    ['engine', { analyzer: 'ai' }],
    ['truncation', { truncated: true }],
    ['language', { options: { ...base.options, language: 'fr' } }],
    ['sprint length', { options: { ...base.options, sprintLengthWeeks: 3 } }],
    ['start date', { options: { ...base.options, startDate: '2026-11-16' } }],
    ['team size', { options: { ...base.options, teamSize: null } }],
    ['notes', { options: { ...base.options, extraInstructions: 'Mobile first' } }],
  ])('changes the key when the %s changes', (_label, change) => {
    expect(planCacheKey({ ...base, ...change } as PlanCacheInput)).not.toBe(planCacheKey(base));
  });
});
