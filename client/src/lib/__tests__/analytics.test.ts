const init = jest.fn();
const capture = jest.fn();
const identifyMock = jest.fn();
const reset = jest.fn();

jest.mock('posthog-js', () => ({ __esModule: true, default: { init, capture, identify: identifyMock, reset } }));

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('analytics', () => {
  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
  });

  it('no-ops without a key (SDK never loaded)', async () => {
    jest.doMock('@/config', () => ({ POSTHOG_KEY: '', POSTHOG_HOST: 'https://eu.i.posthog.com' }));
    const { track, identify, resetAnalytics } = await import('../observability/analytics');
    track('task_created');
    identify('u1');
    resetAnalytics();
    await flush();
    expect(init).not.toHaveBeenCalled();
    expect(capture).not.toHaveBeenCalled();
    expect(identifyMock).not.toHaveBeenCalled();
  });

  it('initialises privately and forwards only the user id', async () => {
    jest.doMock('@/config', () => ({ POSTHOG_KEY: 'phc_test', POSTHOG_HOST: 'https://eu.i.posthog.com' }));
    const { track, identify } = await import('../observability/analytics');
    (identify as (id: string, extra?: unknown) => void)('u1', { email: 'a@b.c', name: 'A' });
    track('task_created', { n: 1 });
    await flush();
    expect(init).toHaveBeenCalledWith('phc_test', expect.objectContaining({
      autocapture: false, disable_session_recording: true, mask_all_text: true, person_profiles: 'identified_only',
    }));
    expect(identifyMock).toHaveBeenCalledWith('u1');
    expect(capture).toHaveBeenCalledWith('task_created', { n: 1 });
  });
});
