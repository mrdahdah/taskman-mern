import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SubtaskList from '../components/SubtaskList';
import { makeTask } from './fixtures';

const first = makeTask({ _id: 'a', title: 'Alpha', position: 10 });
const second = makeTask({ _id: 'b', title: 'Beta', position: 20 });
const third = makeTask({ _id: 'c', title: 'Gamma', position: 30 });

describe('SubtaskList reorder', () => {
  it('renders subtasks sorted by position', () => {
    render(<SubtaskList subtasks={[third, first, second]} canWrite canDelete={false} onReorder={jest.fn()} />);
    const names = screen.getAllByRole('listitem').map(item => within(item).getByText(/Alpha|Beta|Gamma/).textContent);
    expect(names).toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  it('moves a subtask between its new neighbours', async () => {
    const onReorder = jest.fn();
    render(<SubtaskList subtasks={[first, second, third]} canWrite canDelete={false} onReorder={onReorder} />);
    await userEvent.click(screen.getByRole('button', { name: 'Move subtask "Gamma" up' }));
    expect(onReorder).toHaveBeenCalledWith(third, 15);
    await userEvent.click(screen.getByRole('button', { name: 'Move subtask "Alpha" down' }));
    expect(onReorder).toHaveBeenLastCalledWith(first, 25);
  });

  it('disables up on the first and down on the last', () => {
    render(<SubtaskList subtasks={[first, second]} canWrite canDelete={false} onReorder={jest.fn()} />);
    expect(screen.getByRole('button', { name: 'Move subtask "Alpha" up' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move subtask "Beta" down' })).toBeDisabled();
  });

  it('has no move buttons without tasks:write', () => {
    render(<SubtaskList subtasks={[first, second]} canWrite={false} canDelete={false} onReorder={jest.fn()} />);
    expect(screen.queryByRole('button', { name: /Move subtask/ })).not.toBeInTheDocument();
  });
});
