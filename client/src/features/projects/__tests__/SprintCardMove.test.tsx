import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { SprintCard, type Sprint } from '@/features/projects';
import { makeSprint } from './fixtures';

const noop = () => undefined;

const renderCard = (sprint: Sprint, props: { canManage?: boolean; onMove?: jest.Mock; canMoveUp?: boolean; canMoveDown?: boolean } = {}) =>
  render(
    <MemoryRouter initialEntries={['/demo/projects/p1']}>
      <SprintCard
        sprint={sprint}
        tasks={[]}
        subtasks={new Map()}
        expanded={false}
        onToggle={noop}
        canManage={props.canManage ?? true}
        canWriteTasks={false}
        blockedByActive={false}
        onStart={noop}
        onComplete={noop}
        onEdit={noop}
        onDelete={noop}
        onMove={props.onMove}
        canMoveUp={props.canMoveUp}
        canMoveDown={props.canMoveDown}
        onOpenTask={noop}
        onToggleSubtask={noop}
        onQuickAdd={async () => undefined}
      />
    </MemoryRouter>,
  );

describe('SprintCard move buttons', () => {
  it('shows Move up / Move down for a planned sprint a manager can reorder', async () => {
    const onMove = jest.fn();
    const sprint = makeSprint({ name: 'Sprint 2', status: 'planned' });
    renderCard(sprint, { onMove, canMoveUp: true, canMoveDown: true });
    await userEvent.click(screen.getByRole('button', { name: 'Move Sprint 2 earlier' }));
    await userEvent.click(screen.getByRole('button', { name: 'Move Sprint 2 later' }));
    expect(onMove).toHaveBeenNthCalledWith(1, sprint, -1);
    expect(onMove).toHaveBeenNthCalledWith(2, sprint, 1);
  });

  it('disables the button at the ends', () => {
    renderCard(makeSprint({ name: 'Sprint 2', status: 'planned' }), { onMove: jest.fn(), canMoveUp: false, canMoveDown: true });
    expect(screen.getByRole('button', { name: 'Move Sprint 2 earlier' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Sprint 2 later' })).toBeEnabled();
  });

  it.each(['active', 'completed'] as const)('hides them for a %s sprint', status => {
    renderCard(makeSprint({ status }), { onMove: jest.fn(), canMoveUp: true, canMoveDown: true });
    expect(screen.queryByRole('button', { name: /^Move .* (earlier|later)$/ })).not.toBeInTheDocument();
  });

  it('hides them without projects:write', () => {
    renderCard(makeSprint({ status: 'planned' }), { canManage: false, onMove: jest.fn(), canMoveUp: true, canMoveDown: true });
    expect(screen.queryByRole('button', { name: /^Move .* (earlier|later)$/ })).not.toBeInTheDocument();
  });
});
