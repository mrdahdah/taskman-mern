import { useMemo, useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Toaster, toast } from '@/components/ds';
import { planActions } from '../components/actions';
import { ReviewStep } from '../components/ReviewStep';
import type { PlanContent } from '../types';
import { makeAiPlan, makeItem, makePlan } from './fixtures';

jest.setTimeout(30000);

const Harness = ({ initial }: { initial: PlanContent }) => {
  const [draft, setDraft] = useState(initial);
  const actions = useMemo(() => planActions(change => setDraft(current => change(current))), []);
  return (
    <>
      <ReviewStep
        plan={makeAiPlan()} draft={draft} dirty={false} actions={actions} creating={false} createError={null}
        canRegenerate onCreate={jest.fn()} onRegenerate={jest.fn()} onDiscard={jest.fn()} onDismissError={jest.fn()}
      />
      <Toaster />
    </>
  );
};

const plan = makePlan({
  epics: [{ ref: 'E1', title: 'Catalogue', description: 'Browse' }, { ref: 'E2', title: 'Checkout', description: '' }],
  items: [makeItem({ ref: 'A', epicRef: 'E1' }), makeItem({ ref: 'B', epicRef: 'E1', sprintIndex: 0, title: 'Second' })],
});

afterEach(() => { toast.clear(); });

describe('review ordering', () => {
  it('lists features, reorders them, and removes one with Undo', async () => {
    const user = userEvent.setup();
    render(<Harness initial={plan} />);
    await user.click(screen.getByRole('tab', { name: 'Features 2' }));
    const names = () => within(screen.getByRole('list', { name: 'Features' })).getAllByRole('listitem').map(li => li.textContent ?? '');
    expect(names()[0]).toContain('Catalogue');
    expect(names()[0]).toContain('2 tasks');
    expect(screen.getByRole('button', { name: 'Move up: Catalogue' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Move down: Catalogue' }));
    expect(names()[0]).toContain('Checkout');
    expect(names()[1]).toContain('Catalogue');

    await user.click(screen.getByRole('button', { name: 'Delete feature Checkout' }));
    expect(screen.getByRole('tab', { name: 'Features 1' })).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(screen.getByRole('tab', { name: 'Features 2' })).toBeInTheDocument();
  });

  it('moves a sprint and a task with the arrow buttons', async () => {
    const user = userEvent.setup();
    render(<Harness initial={plan} />);
    await user.click(screen.getByRole('button', { name: 'Move down: Sprint 1' }));
    const regions = screen.getAllByRole('region').map(region => region.getAttribute('aria-label'));
    expect(regions.indexOf('Sprint 1')).toBeLessThan(regions.indexOf('Sprint 2'));
    // The sprints swapped: the first one now holds the old second sprint, renumbered
    expect(screen.getByRole('region', { name: 'Sprint 2' })).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Tasks of Sprint 2' });
    expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('Browse the catalogue');
    await user.click(within(list).getByRole('button', { name: 'Move down: Browse the catalogue' }));
    expect(within(screen.getByRole('list', { name: 'Tasks of Sprint 2' })).getAllByRole('listitem')[1]).toHaveTextContent('Browse the catalogue');
  });
});
