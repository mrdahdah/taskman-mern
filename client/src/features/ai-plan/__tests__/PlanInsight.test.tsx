import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PlanInsight } from '../components/PlanInsight';
import { formatDuration } from '../lib/insight';
import { makeAiTrace, makeRulesTrace } from './fixtures';

const open = async () => userEvent.click(screen.getByRole('button', { name: /How TaskMan made this plan/ }));

describe('PlanInsight', () => {
  it('renders nothing without a trace', () => {
    const { container } = render(<PlanInsight trace={null} />);
    expect(container).toBeEmptyDOMElement();
    const other = render(<PlanInsight trace={undefined} />);
    expect(other.container).toBeEmptyDOMElement();
  });

  it('is collapsed by default and opens on demand', async () => {
    render(<PlanInsight trace={makeAiTrace()} />);
    const button = screen.getByRole('button', { name: /How TaskMan made this plan/ });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await open();
    expect(button).toHaveAttribute('aria-expanded', 'true');
  });

  it('shows the AI steps, model, tokens, durations, documents and approach', async () => {
    render(<PlanInsight trace={makeAiTrace()} />);
    await open();
    expect(screen.getByText('Analyzed by claude-sonnet-5-5')).toBeInTheDocument();
    expect(screen.getByText(/1,500 in · 700 out/)).toBeInTheDocument();
    expect(screen.getByText('2 min 15 s')).toBeInTheDocument();
    expect(screen.getByText('0.8 s')).toBeInTheDocument();
    expect(screen.getByText('You picked this engine.')).toBeInTheDocument();
    expect(screen.getByText('spec.pdf')).toBeInTheDocument();
    expect(screen.getByText('I read the specification as a shop with two phases.')).toHaveAttribute('dir', 'auto');
    expect(screen.getByText('I grouped payments into the second sprint.')).toBeInTheDocument();
    expect(screen.queryByText('No AI used')).not.toBeInTheDocument();
  });

  it('shows the rules engine as no AI, with translated findings and no unknown codes', async () => {
    render(<PlanInsight trace={makeRulesTrace()} />);
    await open();
    expect(screen.getByText('No AI used')).toBeInTheDocument();
    expect(screen.getByText('Analyzed by rules, no AI')).toBeInTheDocument();
    expect(screen.getByText('4 headings in the document')).toBeInTheDocument();
    expect(screen.getByText('1 duplicate merged')).toBeInTheDocument();
    expect(screen.queryByText(/unknown_code/)).not.toBeInTheDocument();
  });

  it('shows a backlog import as exact and without AI', async () => {
    const trace = makeRulesTrace();
    render(<PlanInsight trace={{
      ...trace,
      engine: 'backlog',
      steps: [{ key: 'route', ms: 1, facts: { engine: 'backlog', reason: 'backlog' } }, { key: 'analyze', ms: 10, facts: {} }],
      findings: [{ code: 'backlog_tasks', count: 12 }],
    }}
    />);
    await open();
    expect(screen.getByText('Read as a backlog, no AI')).toBeInTheDocument();
    expect(screen.getByText(/imported as written/)).toBeInTheDocument();
    expect(screen.getByText('12 tasks read from the backlog')).toBeInTheDocument();
  });

  it('reveals Claude’s reasoning on demand and hides it when empty', async () => {
    const { unmount } = render(<PlanInsight trace={makeAiTrace({ thinking: 'First I looked at the phases.\n\nThen the risks.' })} />);
    await open();
    const toggle = screen.getByRole('button', { name: /Show Claude.s reasoning/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(toggle);
    expect(screen.getByRole('button', { name: /Hide Claude.s reasoning/ })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/First I looked at the phases/)).toBeVisible();
    unmount();
    render(<PlanInsight trace={makeAiTrace({ thinking: '' })} />);
    await open();
    expect(screen.queryByRole('button', { name: /reasoning/ })).not.toBeInTheDocument();
  });

  it('shows a repair step and the document badges', async () => {
    const trace = makeAiTrace({
      files: [{ name: 'scan.pdf', kind: 'pdf', chars: 100, truncated: true, pictures: true }],
    });
    trace.steps.splice(3, 0, { key: 'repair', ms: 4000, facts: { reason: 'cut_off' } });
    render(<PlanInsight trace={trace} />);
    await open();
    expect(screen.getByText('Fixed the first answer')).toBeInTheDocument();
    expect(screen.getByText('The first answer was cut off, so it was completed.')).toBeInTheDocument();
    expect(screen.getByText('Read from pictures')).toBeInTheDocument();
    expect(screen.getAllByText('Shortened').length).toBeGreaterThan(0);
  });
});

describe('formatDuration', () => {
  const t = (key: string, options?: Record<string, unknown>) => `${key}:${JSON.stringify(options ?? {})}`;
  it('picks the unit', () => {
    expect(formatDuration(10, t)).toContain('duration.lt');
    expect(formatDuration(42_000, t)).toContain('"value":"42"');
    expect(formatDuration(120_000, t)).toContain('duration.min:');
  });
});
