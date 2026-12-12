import { shouldAutoUpdate } from '../autoUpdate';

describe('shouldAutoUpdate (FR-PWA, ISO 25010 maintainability: updates reach returning visitors)', () => {
  it.each(['/', '/login', '/signup', '/quality', '/quality/'])('applies updates at once on the public page %s', path => {
    expect(shouldAutoUpdate(path)).toBe(true);
  });

  it.each(['/demo-workspace/tasks', '/settings/profile', '/qualityx', '/login/extra', ''])('keeps the banner on %s', path => {
    expect(shouldAutoUpdate(path)).toBe(false);
  });
});
