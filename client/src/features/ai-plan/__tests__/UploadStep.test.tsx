import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { settings } from '@/features/ai-review/__tests__/fixtures';
import type { AiSettings } from '@/features/ai-review/types';
import { UploadStep } from '../components/UploadStep';
import type { PlanApiError } from '../types';

jest.setTimeout(30000);

interface Overrides {
  settings?: AiSettings | null;
  settingsLoading?: boolean;
  settingsError?: string;
  canManageSettings?: boolean;
  busy?: boolean;
  error?: PlanApiError | null;
  failure?: string;
}

const MB = 1024 * 1024;

/** Settings with the server's own limits: 4 MB in total, and which engines can run. */
const withPlan = (plan: Partial<AiSettings['plan']>, overrides: Partial<AiSettings> = {}) => {
  const base = settings(overrides);
  return settings({ ...overrides, plan: { ...base.plan, maxBytes: 4 * MB, ...plan } });
};

const setup = (overrides: Overrides = {}) => {
  const props = {
    onStart: jest.fn(),
    onOpenActive: jest.fn(),
    onRetrySettings: jest.fn(),
  };
  render(
    <MemoryRouter>
      <UploadStep
        slug="demo"
        settings={overrides.settings === undefined ? withPlan({}) : overrides.settings}
        settingsLoading={overrides.settingsLoading ?? false}
        settingsError={overrides.settingsError ?? ''}
        canManageSettings={overrides.canManageSettings ?? true}
        initial={null}
        busy={overrides.busy ?? false}
        error={overrides.error ?? null}
        failure={overrides.failure ?? ''}
        {...props}
      />
    </MemoryRouter>,
  );
  return props;
};

const file = (name = 'bookshop.pdf', size = 2048) => new File([new Uint8Array(size)], name, { type: 'application/pdf' });
const dropzone = () => screen.getByLabelText(/Drop your documents here|Add more documents/);
const analyze = () => screen.getByRole('button', { name: /Analyze (document|\d+ documents)|Uploading/ });
const openOptions = async (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: /^Options/ }));

describe('UploadStep', () => {
  it('is one compact analysis card: the switch, one line for the engine, the usage as a badge', () => {
    setup();
    const card = screen.getByRole('region', { name: 'Analysis' });
    expect(within(card).getByRole('radio', { name: 'AI' })).toBeChecked();
    expect(within(card).getByText('One Claude request. The text is sent to Anthropic.')).toBeInTheDocument();
    expect(within(card).getByText('2 of 20 today')).toBeInTheDocument();
    // The old always-visible explanations are gone
    expect(screen.queryByText(/AI is on for this workspace/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Nothing is sent until you press Analyze/)).not.toBeInTheDocument();
  });

  it('keeps what happens to the documents in a disclosure that starts collapsed, with three short bullets', async () => {
    const user = userEvent.setup();
    setup();
    const toggle = screen.getByRole('button', { name: 'What happens to your documents' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const panel = screen.getByRole('region', { name: 'What happens to your documents' });
    expect(within(panel).getAllByRole('listitem')).toHaveLength(3);
    expect(within(panel).getByText(/Sent to Claude \(Anthropic\)/)).toBeInTheDocument();
    expect(within(panel).getByText(/Never the documents/)).toBeInTheDocument();
  });

  it('switches the line and the privacy bullets to Python: no AI involved', async () => {
    const user = userEvent.setup();
    setup({ settings: withPlan({ engines: { ai: true, rules: true } }) });
    await user.click(screen.getByRole('radio', { name: 'Python' }));
    expect(screen.getByText('Runs on TaskMan, no AI.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'What happens to your documents' }));
    const panel = screen.getByRole('region', { name: 'What happens to your documents' });
    expect(within(panel).getByText(/Nothing is sent to an AI provider/)).toBeInTheDocument();
    expect(within(panel).queryByText(/Sent to Claude/)).not.toBeInTheDocument();
  });

  it('folds the options away with a one-line summary, and unfolds them to edit', async () => {
    const user = userEvent.setup();
    const { onStart } = setup();
    const toggle = screen.getByRole('button', { name: /^Options/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveTextContent(/2-week sprints · starts .* · English/);
    // The hints that only repeated the label are gone; the key format stays
    await openOptions(user);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).not.toHaveTextContent(/2-week sprints/);
    expect(screen.getByText(/2 to 6 letters or digits/)).toBeInTheDocument();
    expect(screen.queryByText('Defaults to next Monday.')).not.toBeInTheDocument();
    expect(screen.queryByText(/Used to size the sprints/)).not.toBeInTheDocument();

    await user.upload(dropzone(), file());
    await user.type(screen.getByLabelText('Project name'), 'Online Bookshop');
    await user.type(screen.getByLabelText('Project key'), 'bo-ok');
    expect(screen.getByLabelText('Project key')).toHaveValue('BOOK');
    await user.type(screen.getByLabelText('Team size'), '6');
    await user.type(screen.getByLabelText('Extra instructions'), 'Mobile first');
    await user.click(screen.getByRole('radio', { name: '3 weeks' }));
    await user.click(analyze());

    const [sent, options] = onStart.mock.calls[0];
    expect(sent).toHaveLength(1);
    expect(options).toMatchObject({
      projectName: 'Online Bookshop', projectKey: 'BOOK', sprintLengthWeeks: 3, teamSize: '6', extraInstructions: 'Mobile first', language: 'en', engine: 'ai',
    });
    expect(options.startDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('adds several documents, shows each with its size, and counts the total against the 4 MB limit', async () => {
    const user = userEvent.setup();
    const { onStart } = setup();
    expect(analyze()).toBeDisabled();
    expect(screen.getByText('Choose a document to continue.')).toBeInTheDocument();

    await user.upload(dropzone(), [file('a.pdf', 1 * MB), file('b.pptx', 1 * MB + 524_288)]);
    const list = screen.getByRole('list', { name: 'Chosen documents' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getByText('a.pdf')).toBeInTheDocument();
    expect(screen.getByText('2.5 MB of 4 MB')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Total size of the documents' })).toHaveAttribute('aria-valuenow', '63');

    // More can be added later; the same file twice is ignored
    await user.upload(dropzone(), [file('c.md', 1024), file('a.pdf', 1 * MB)]);
    expect(within(screen.getByRole('list', { name: 'Chosen documents' })).getAllByRole('listitem')).toHaveLength(3);
    expect(analyze()).toHaveTextContent('Analyze 3 documents');

    await user.click(analyze());
    expect(onStart.mock.calls[0][0].map((item: File) => item.name)).toEqual(['a.pdf', 'b.pptx', 'c.md']);
  });

  it('removes one document without touching the others', async () => {
    const user = userEvent.setup();
    setup();
    await user.upload(dropzone(), [file('a.pdf'), file('b.md')]);
    await user.click(screen.getByRole('button', { name: 'Remove a.pdf' }));
    expect(screen.queryByText('a.pdf')).not.toBeInTheDocument();
    expect(screen.getByText('b.md')).toBeInTheDocument();
    expect(analyze()).toHaveTextContent('Analyze document');
    await user.click(screen.getByRole('button', { name: 'Remove b.md' }));
    expect(analyze()).toBeDisabled();
  });

  it('names the problem of each document and keeps Analyze off until they are fixed', async () => {
    const user = userEvent.setup({ applyAccept: false });
    const { onStart } = setup();
    await user.upload(dropzone(), [file('photo.png'), file('old.doc'), file('old.ppt'), new File([], 'empty.txt'), file('ok.pdf')]);
    const items = within(screen.getByRole('list', { name: 'Chosen documents' })).getAllByRole('listitem');
    expect(within(items[0]).getByText(/This file type is not supported/)).toBeInTheDocument();
    expect(within(items[1]).getByText(/Old Word files \(\.doc\) are not supported/)).toBeInTheDocument();
    expect(within(items[2]).getByText(/Old PowerPoint files \(\.ppt\) are not supported/)).toBeInTheDocument();
    expect(within(items[3]).getByText('This file is empty.')).toBeInTheDocument();
    expect(within(items[4]).queryByRole('alert')).not.toBeInTheDocument();
    expect(analyze()).toBeDisabled();

    for (const name of ['photo.png', 'old.doc', 'old.ppt', 'empty.txt']) await user.click(screen.getByRole('button', { name: `Remove ${name}` }));
    expect(analyze()).toBeEnabled();
    expect(onStart).not.toHaveBeenCalled();
  });

  it('refuses a total over the limit even when every file is under it, and more than 10 files', async () => {
    const user = userEvent.setup();
    setup();
    await user.upload(dropzone(), [file('a.pdf', 3 * MB), file('b.pdf', 2 * MB)]);
    expect(screen.getByText(/5 MB of 4 MB: too large/)).toBeInTheDocument();
    expect(analyze()).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Remove b.pdf' }));
    expect(analyze()).toBeEnabled();

    await user.upload(dropzone(), Array.from({ length: 11 }, (_, index) => file(`doc${index}.md`, 10)));
    expect(screen.getByText('At most 10 documents at once.')).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Chosen documents' })).getAllByRole('listitem')).toHaveLength(10);
  });

  describe('when AI is not available', () => {
    it('says it is off, links to the settings for someone who can manage them, and uses Python', async () => {
      const user = userEvent.setup();
      const { onStart } = setup({ settings: withPlan({ engines: { ai: false, rules: true, aiReason: 'off' } }, { enabled: false }) });
      expect(screen.getByRole('radio', { name: 'AI' })).toBeDisabled();
      expect(screen.getByRole('radio', { name: 'Python' })).toBeChecked();
      expect(screen.getByText(/AI is off for this workspace\./)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Turn on' })).toHaveAttribute('href', '/demo/settings#ai-review-heading');
      await user.upload(dropzone(), file());
      await user.click(analyze());
      expect(onStart.mock.calls[0][1]).toMatchObject({ engine: 'rules' });
    });

    it('asks people who cannot manage settings to ask an admin, without a link', () => {
      setup({ settings: withPlan({ engines: { ai: false, rules: true, aiReason: 'off' } }, { enabled: false }), canManageSettings: false });
      expect(screen.getByText('AI is off for this workspace (ask an admin).')).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Turn on' })).not.toBeInTheDocument();
    });

    it('says when the server has no Claude key', () => {
      setup({ settings: withPlan({ engines: { ai: false, rules: true, aiReason: 'not_configured' } }, { available: false }) });
      expect(screen.getByText('AI is not set up on this server.')).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Turn on' })).not.toBeInTheDocument();
    });

    it('reads an older server (no engine flags) the way it always did: AI only, off blocks the upload', async () => {
      const user = userEvent.setup();
      setup({ settings: settings({ enabled: false }) });
      expect(screen.getByRole('radio', { name: 'Python' })).toBeDisabled();
      expect(screen.getByText(/AI is off for this workspace\./)).toBeInTheDocument();
      await user.upload(dropzone(), file());
      expect(analyze()).toBeDisabled();
    });
  });

  it('preselects AI when both engines can run, and sends the engine with the documents', async () => {
    const user = userEvent.setup();
    const { onStart } = setup({ settings: withPlan({ engines: { ai: true, rules: true } }) });
    expect(screen.getByRole('radio', { name: 'AI' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Python' })).not.toBeChecked();
    await user.upload(dropzone(), file());
    await user.click(analyze());
    expect(onStart.mock.calls[0][1]).toMatchObject({ engine: 'ai' });
  });

  it('blocks the upload at the daily limit, and says so beside the badge', async () => {
    const user = userEvent.setup();
    setup({ settings: withPlan({ dailyLimit: 20, usedToday: 20 }) });
    expect(screen.getByText('20 of 20 today')).toBeInTheDocument();
    expect(screen.getByText(/used its 20 AI project plans for today/)).toBeInTheDocument();
    await user.upload(dropzone(), file());
    expect(analyze()).toBeDisabled();
  });

  it('shows the settings check failing with a retry', async () => {
    const user = userEvent.setup();
    const { onRetrySettings } = setup({ settings: null, settingsError: 'We could not load the AI settings.' });
    expect(screen.getByText('We could not load the AI settings.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetrySettings).toHaveBeenCalled();
  });

  it('shows a refused upload in the interface language and offers to open the plan already running', async () => {
    const user = userEvent.setup();
    const { onOpenActive } = setup({ error: { status: 409, code: 'PLAN_IN_PROGRESS', message: 'raw english', suggestion: '' } });
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText(/already being analyzed for you/)).toBeInTheDocument();
    await user.click(within(alert).getByRole('button', { name: 'Open it' }));
    expect(onOpenActive).toHaveBeenCalled();
  });

  it('names the refused file when the server refuses one of several', () => {
    setup({ error: { status: 415, code: 'UNSUPPORTED_TYPE', message: 'deck.ppt: Old .ppt files are not supported.', suggestion: '' } });
    expect(screen.getByRole('alert')).toHaveTextContent(/^.*deck\.ppt: This file is not a PDF, Word, PowerPoint/);
  });

  it('shows why the last generation failed', () => {
    setup({ failure: 'The AI provider is limiting requests. Try again later.' });
    expect(screen.getByRole('alert')).toHaveTextContent('The AI provider is limiting requests');
  });
});
