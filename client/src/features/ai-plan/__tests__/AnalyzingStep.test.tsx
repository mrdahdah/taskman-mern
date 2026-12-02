import { render, screen } from '@testing-library/react';
import { AnalyzingStep } from '../components/AnalyzingStep';
import { makeAiPlan } from './fixtures';

const base = makeAiPlan({ status: 'running', plan: null, completedAt: null, startedAt: new Date().toISOString() });
const props = { cancelling: false, timedOut: false, onCancel: jest.fn() };

describe('AnalyzingStep live status', () => {
  it('shows the live phase and counters while the plan is written', () => {
    const live = { phase: 'writing' as const, sprints: 3, tasks: 18, subtasks: 40, chars: 5000, at: new Date().toISOString() };
    render(<AnalyzingStep plan={{ ...base, live }} {...props} />);
    expect(screen.getByText('Writing the plan…')).toBeInTheDocument();
    expect(screen.getByText('3 sprints · 18 tasks · 40 subtasks so far')).toBeInTheDocument();
    expect(screen.queryByText('Designing the sprints…', { selector: 'p' })).not.toBeInTheDocument();
  });

  it('shows no counters outside the writing phase', () => {
    const live = { phase: 'reading' as const, sprints: 0, tasks: 0, subtasks: 0, chars: 0, at: new Date().toISOString() };
    render(<AnalyzingStep plan={{ ...base, live }} {...props} />);
    expect(screen.getByText('Reading the documents…')).toBeInTheDocument();
    expect(screen.queryByText(/so far/)).not.toBeInTheDocument();
  });

  it('falls back to the time-based phases without live data', () => {
    render(<AnalyzingStep plan={{ ...base, live: null }} {...props} />);
    expect(screen.getByText('Designing the sprints…', { selector: 'p' })).toBeInTheDocument();
    expect(screen.queryByText(/so far/)).not.toBeInTheDocument();
  });
});
