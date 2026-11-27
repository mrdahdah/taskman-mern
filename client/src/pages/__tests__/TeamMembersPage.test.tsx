import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import TeamMembersPage from '../TeamMembersPage';
import api from '@/utils/api';
import { toast } from '@/components/ds';

jest.mock('@/utils/api', () => ({
  __esModule: true,
  default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() },
  getApiErrorMessage: (_err: unknown, fallback: string) => fallback,
}));

let granted: string[] = [];
jest.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({
    can: (permission: string) => granted.includes(permission),
    user: { _id: 'u1', name: 'Ada Owner' },
    loading: false,
  }),
}));

const mockedApi = api as jest.Mocked<typeof api>;

const invitation = {
  _id: 'inv1',
  email: 'teammate@example.com',
  roleId: { _id: 'r-viewer', name: 'Viewer' },
  invitedBy: { _id: 'u1', name: 'Ada Owner' },
  expiresAt: '2026-11-10T10:00:00.000Z',
  createdAt: '2026-11-07T10:00:00.000Z',
};

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/demo/team']}>
      <Routes>
        <Route path="/:workspaceSlug/team" element={<TeamMembersPage />} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  jest.clearAllMocks();
  granted = ['users:read', 'users:write'];
  mockedApi.get.mockImplementation(async (url: string) => {
    if (url.endsWith('/invitations')) return { data: [invitation] };
    if (url.endsWith('/roles')) return { data: [{ _id: 'r-viewer', name: 'Viewer', description: '', isSystem: true }] };
    return {
      data: {
        owner: 'u1',
        members: [{ user: { _id: 'u1', name: 'Ada Owner', email: 'ada@example.com' }, roleId: { _id: 'r-po', name: 'Product Owner', description: '' }, joinedAt: '2026-11-01' }],
      },
    };
  });
});

describe('TeamMembersPage pending invitations', () => {
  it('resends an invitation and confirms it', async () => {
    const success = jest.spyOn(toast, 'success');
    mockedApi.post.mockResolvedValue({ data: { emailSent: true, expiresAt: '2026-11-11T10:00:00.000Z' } });
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'Resend invitation to teammate@example.com' }));

    expect(mockedApi.post).toHaveBeenCalledWith('/workspaces/demo/invitations/inv1/resend');
    await waitFor(() => expect(success).toHaveBeenCalledWith('New invitation link sent to teammate@example.com.'));
  });

  it('warns when the new link could not be emailed', async () => {
    const error = jest.spyOn(toast, 'error');
    mockedApi.post.mockResolvedValue({ data: { emailSent: false, expiresAt: invitation.expiresAt } });
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'Resend invitation to teammate@example.com' }));

    await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringMatching(/could not be delivered/)));
  });

  it('copies the new link for the inviter to send when the email could not be delivered', async () => {
    const info = jest.spyOn(toast, 'info');
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const link = 'https://taskman.test/accept-invite/abc123';
    mockedApi.post.mockResolvedValue({ data: { emailSent: false, expiresAt: invitation.expiresAt, inviteLink: link } });
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'Resend invitation to teammate@example.com' }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(link));
    expect(info).toHaveBeenCalledWith(expect.stringMatching(/link was copied/));
  });

  it('cancels an invitation after confirmation', async () => {
    mockedApi.delete.mockResolvedValue({ data: { message: 'Invitation cancelled' } });
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'Cancel invitation for teammate@example.com' }));
    const dialog = await screen.findByRole('alertdialog');
    const confirm = Array.from(dialog.querySelectorAll('button')).find((button) => /cancel invitation/i.test(button.textContent ?? ''));
    await userEvent.click(confirm!);

    await waitFor(() => expect(mockedApi.delete).toHaveBeenCalledWith('/workspaces/demo/invitations/inv1'));
  });

  it('hides both actions from members who cannot manage people', async () => {
    granted = ['users:read'];
    renderPage();

    expect(await screen.findByText('teammate@example.com')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Resend invitation/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Cancel invitation/ })).not.toBeInTheDocument();
  });
});
