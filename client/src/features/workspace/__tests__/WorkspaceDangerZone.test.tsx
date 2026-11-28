import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import api from '@/utils/api';
import { WorkspaceDangerZone } from '../components/WorkspaceDangerZone';
import type { WorkspaceMember } from '../types';

jest.mock('@/utils/api', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn() },
  getApiErrorMessage: (err: unknown, fallback: string) =>
    (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback,
}));

const mockedApi = api as jest.Mocked<typeof api>;

const member = (id: string, name: string): WorkspaceMember => ({
  _id: id, name, email: `${id}@example.com`, avatarUrl: '', jobTitle: '', role: 'member', joinedAt: '2030-01-01',
});
const members = [member('u1', 'Olivia Owner'), member('u2', 'Dan Developer')];

const renderZone = (props: Partial<React.ComponentProps<typeof WorkspaceDangerZone>> = {}) => {
  const onTransferred = jest.fn();
  render(
    <MemoryRouter initialEntries={['/demo/settings']}>
      <Routes>
        <Route
          path="/demo/settings"
          element={
            <WorkspaceDangerZone
              workspace={{ slug: 'demo', owner: 'u1' }}
              members={members}
              currentUserId="u1"
              onTransferred={onTransferred}
              {...props}
            />
          }
        />
        <Route path="/demo/projects" element={<p>Projects page</p>} />
      </Routes>
    </MemoryRouter>,
  );
  return onTransferred;
};

beforeEach(() => jest.clearAllMocks());

describe('WorkspaceDangerZone', () => {
  it('shows to the owner only', () => {
    renderZone({ currentUserId: 'u2' });
    expect(screen.queryByRole('heading', { name: 'Danger zone' })).not.toBeInTheDocument();
  });

  it('shows to the owner, listing the other members', () => {
    renderZone();
    expect(screen.getByRole('heading', { name: 'Danger zone' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Dan Developer' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Olivia Owner' })).not.toBeInTheDocument();
  });

  it('transfers ownership after a confirmation', async () => {
    mockedApi.post.mockResolvedValue({ data: { owner: 'u2' } });
    const onTransferred = renderZone();

    const button = screen.getByRole('button', { name: 'Transfer ownership' });
    expect(button).toBeDisabled();
    await userEvent.selectOptions(screen.getByLabelText('New owner'), 'u2');
    await userEvent.click(button);

    expect(await screen.findByText('Transfer ownership to Dan Developer?')).toBeInTheDocument();
    expect(mockedApi.post).not.toHaveBeenCalled();
    const confirm = screen.getAllByRole('button', { name: 'Transfer ownership' }).at(-1)!;
    await userEvent.click(confirm);

    await waitFor(() => expect(mockedApi.post).toHaveBeenCalledWith('/workspaces/demo/transfer-ownership', { userId: 'u2' }));
    await waitFor(() => expect(onTransferred).toHaveBeenCalledWith('u2'));
  });

  it('keeps the reset button disabled until the slug is typed exactly', async () => {
    mockedApi.post.mockResolvedValue({ data: { deleted: { tasks: 3, projects: 1, sprints: 2 } } });
    renderZone();

    const reset = screen.getByRole('button', { name: 'Reset workspace data' });
    const input = screen.getByLabelText('Type demo to confirm');
    expect(reset).toBeDisabled();
    await userEvent.type(input, 'Demo');
    expect(reset).toBeDisabled();
    await userEvent.clear(input);
    await userEvent.type(input, 'demo');
    expect(reset).toBeEnabled();

    await userEvent.click(reset);
    await waitFor(() => expect(mockedApi.post).toHaveBeenCalledWith('/workspaces/demo/reset', { confirm: 'demo' }));
    expect(await screen.findByText('Projects page')).toBeInTheDocument();
  });

  it('shows the server message when the reset fails', async () => {
    mockedApi.post.mockRejectedValue({ response: { data: { message: 'Nope' } } });
    renderZone();
    await userEvent.type(screen.getByLabelText('Type demo to confirm'), 'demo');
    await userEvent.click(screen.getByRole('button', { name: 'Reset workspace data' }));
    expect(await screen.findByText('Nope')).toBeInTheDocument();
  });
});
