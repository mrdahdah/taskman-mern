import type { ComponentProps } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { Toaster } from '@/components/ds';
import { aiPlanApi } from '../api';
import { HistoryPanel } from '../components/HistoryPanel';
import { makeAiPlan } from './fixtures';

jest.setTimeout(30000);

jest.mock('../api', () => ({
  aiPlanApi: { list: jest.fn(), get: jest.fn(), remove: jest.fn() },
}));

// The plan socket is driven by hand: no connection is ever opened in a test
type Handler = (payload: { planId: string; status: string }) => void;
const handlers = new Set<Handler>();
jest.mock('@/features/chat/lib/chatClient', () => ({
  chatClient: {
    getState: () => ({ status: 'connected' }),
    subscribe: () => () => undefined,
    on: (_event: string, handler: Handler) => {
      handlers.add(handler);
      return () => { handlers.delete(handler); };
    },
  },
}));

const api = aiPlanApi as jest.Mocked<typeof aiPlanApi>;
const pushed = (planId: string, status: string) => act(() => { handlers.forEach(handler => handler({ planId, status })); });

const row = (index: number, overrides: Parameters<typeof makeAiPlan>[0] = {}) => makeAiPlan({
  _id: `plan-${index}`,
  source: { fileName: `spec-${index}.pdf`, mimeType: 'application/pdf', size: 10, chars: 10, truncated: false },
  createdAt: new Date(Date.now() - index * 3_600_000).toISOString(),
  ...overrides,
});

const page = (from: number, count: number) => Array.from({ length: count }, (_, offset) => row(from + offset));

const renderPanel = (props: Partial<ComponentProps<typeof HistoryPanel>> = {}) => {
  const onOpen = jest.fn();
  render(
    <MemoryRouter>
      <HistoryPanel slug="demo" onOpen={onOpen} {...props} />
      <Toaster />
    </MemoryRouter>,
  );
  return { onOpen };
};

const options = { projectName: '', projectKey: '', sprintLengthWeeks: 2, startDate: '2031-03-03', teamSize: null, extraInstructions: '', language: 'en' as const };

beforeEach(() => {
  jest.resetAllMocks();
  handlers.clear();
});

describe('HistoryPanel', () => {
  it('lists the generations with their documents, engine, status, counts and date', async () => {
    const info = (fileName: string) => ({ fileName, mimeType: 'x', size: 1, chars: 1, truncated: false });
    api.list.mockResolvedValue([
      makeAiPlan({
        _id: 'a',
        source: info('brief.pdf'),
        sources: [info('brief.pdf'), info('deck.pptx'), info('notes.md')],
        options: { ...options, engine: 'rules' },
        counts: { sprints: 2, epics: 3, items: 12, subtasks: 30, criteria: 5, points: 13 },
      }),
      makeAiPlan({ _id: 'b', status: 'failed', counts: null, plan: undefined, errorCode: 'AI_TIMEOUT', source: info('old.docx') }),
    ]);
    renderPanel();
    const list = await screen.findByRole('list');
    const [first, second] = within(list).getAllByRole('listitem');
    expect(within(first).getByText('brief.pdf +2 more', { selector: '.truncate' })).toBeInTheDocument();
    expect(within(first).getByText('Python')).toBeInTheDocument();
    expect(within(first).getByText('Ready')).toBeInTheDocument();
    expect(within(first).getByText('3 epics · 12 tasks · 30 subtasks · 2 sprints')).toBeInTheDocument();
    expect(within(second).getByText('AI')).toBeInTheDocument();
    expect(within(second).getByText('Failed')).toBeInTheDocument();
    expect(within(second).queryByText(/epics/)).not.toBeInTheDocument();
    expect(within(second).queryByRole('button', { name: /^Open/ })).not.toBeInTheDocument();
  });

  it('opens a plan, and shows Regenerate only for the one whose documents are still in this tab', async () => {
    const user = userEvent.setup();
    api.list.mockResolvedValue([row(1, { status: 'failed', counts: null }), row(2)]);
    const onRegenerate = jest.fn();
    const { onOpen } = renderPanel({ regenerateId: 'plan-1', onRegenerate });
    const items = within(await screen.findByRole('list')).getAllByRole('listitem');
    expect(within(items[1]).queryByRole('button', { name: /Regenerate/ })).not.toBeInTheDocument();
    await user.click(within(items[0]).getByRole('button', { name: /Regenerate/ }));
    expect(onRegenerate).toHaveBeenCalled();
    await user.click(within(items[1]).getByRole('button', { name: /^Open/ }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ _id: 'plan-2' }));
  });

  it('loads 20 at a time and appends the next page on "Load more", then stops', async () => {
    const user = userEvent.setup();
    api.list.mockResolvedValueOnce(page(1, 20)).mockResolvedValueOnce(page(21, 5));
    renderPanel();
    expect(await screen.findAllByRole('listitem')).toHaveLength(20);
    expect(api.list).toHaveBeenCalledWith('demo', { limit: 20 });

    await user.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(25));
    expect(api.list).toHaveBeenLastCalledWith('demo', { before: 'plan-20', limit: 20 });
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('deletes after a confirmation, and keeps the row when the person says no', async () => {
    const user = userEvent.setup();
    api.list.mockResolvedValue([row(1), row(2)]);
    api.remove.mockResolvedValue(undefined);
    renderPanel();
    await screen.findByRole('list');

    await user.click(screen.getByRole('button', { name: 'Delete spec-1.pdf' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(api.remove).not.toHaveBeenCalled();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: 'Delete spec-1.pdf' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
    expect(api.remove).toHaveBeenCalledWith('demo', 'plan-1');
    expect(screen.queryByText('spec-1.pdf', { selector: '.truncate' })).not.toBeInTheDocument();
  });

  it('updates a row when the socket says its status changed, without polling', async () => {
    api.list.mockResolvedValue([row(1, { status: 'running', counts: null, plan: undefined })]);
    renderPanel();
    expect(await screen.findByText('Running')).toBeInTheDocument();

    api.get.mockResolvedValue(row(1, { status: 'ready' }));
    pushed('plan-1', 'ready');
    expect(await screen.findByText('Ready')).toBeInTheDocument();
    expect(screen.getByText('1 epics · 3 tasks · 2 subtasks · 2 sprints')).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(api.list).toHaveBeenCalledTimes(1);
  });

  it('reloads the first page when a plan that is not listed yet changes (a generation just started)', async () => {
    api.list.mockResolvedValueOnce([row(1)]).mockResolvedValueOnce([row(9, { status: 'queued', counts: null }), row(1)]);
    renderPanel();
    await screen.findByRole('list');
    pushed('plan-9', 'queued');
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2));
    expect(screen.getByText('Queued')).toBeInTheDocument();
  });

  it('only lists the plans started for the project of a project page', async () => {
    api.list.mockResolvedValue([row(1, { options: { ...options, targetProjectId: 'p1' } }), row(2)]);
    renderPanel({ targetProjectId: 'p1' });
    expect(await screen.findAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('spec-1.pdf', { selector: '.truncate' })).toBeInTheDocument();
  });

  it('renders nothing for a person with no history', async () => {
    api.list.mockResolvedValue([]);
    const { container } = render(<MemoryRouter><HistoryPanel slug="demo" onOpen={jest.fn()} /></MemoryRouter>);
    await waitFor(() => expect(api.list).toHaveBeenCalled());
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
