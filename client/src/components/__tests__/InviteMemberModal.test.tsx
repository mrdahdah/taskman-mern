import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import InviteMemberModal from '../InviteMemberModal';
import api from '@/utils/api';

jest.mock('@/utils/api', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn() },
}));

const mockedApi = api as jest.Mocked<typeof api>;
const roles = [{ _id: 'r-viewer', name: 'Viewer', description: 'Reads' }];

const invite = async () => {
  render(<InviteMemberModal open onOpenChange={jest.fn()} workspaceSlug="demo" />);
  await userEvent.type(await screen.findByLabelText(/email address/i), 'friend@gmail.com');
  await userEvent.click(screen.getByRole('button', { name: /send invitation/i }));
};

describe('InviteMemberModal', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedApi.get.mockResolvedValue({ data: roles });
  });

  it('offers the link to copy when the invitation email could not be delivered', async () => {
    const link = 'https://taskman.test/accept-invite/abc123';
    mockedApi.post.mockResolvedValue({ data: { emailSent: false, inviteLink: link } });
    await invite();

    expect(await screen.findByText(/copy the link below and send it yourself/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Invitation link')).toHaveValue(link);
    expect(screen.getByRole('button', { name: /copy invitation link/i })).toBeInTheDocument();
  });

  it('shows no link when the email went out', async () => {
    mockedApi.post.mockResolvedValue({ data: { emailSent: true } });
    await invite();

    expect(await screen.findByText(/invitation sent/i)).toBeInTheDocument();
    expect(screen.queryByLabelText('Invitation link')).not.toBeInTheDocument();
  });
});
