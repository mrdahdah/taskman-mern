import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PermissionContext } from '@/context/PermissionContext';
import type { PermissionContextValue } from '@/context/permissionTypes';
import { workspaceApi } from '@/features/workspace';
import ProjectFormDialog from '../components/ProjectFormDialog';
import { makeProject } from './fixtures';

// Dialogs and portals are slow on constrained machines.
jest.setTimeout(30000);

const renderDialog = (project = makeProject({ name: 'Website', color: 'violet', icon: 'rocket' })) =>
  render(<ProjectFormDialog open onOpenChange={jest.fn()} project={project} onSubmit={jest.fn().mockResolvedValue(undefined)} />);

const previewFill = () => within(screen.getByTestId('project-preview')).getByTestId('project-folder-icon').querySelector('rect');

describe('ProjectFormDialog appearance', () => {
  it('previews the project color and icon as a large folder', () => {
    renderDialog();
    const folder = within(screen.getByTestId('project-preview')).getByTestId('project-folder-icon');
    expect(folder).toHaveClass('size-14');
    expect(previewFill()).toHaveClass('text-project-violet');
  });

  it('updates the preview and the icon options when the color changes', async () => {
    renderDialog();
    await userEvent.click(screen.getByRole('radio', { name: 'Lagoon' }));
    expect(previewFill()).toHaveClass('text-project-teal');
    const iconGroup = screen.getByRole('group', { name: 'Icon' });
    const options = within(iconGroup).getAllByTestId('project-folder-icon');
    expect(options).toHaveLength(8);
    for (const option of options) expect(option.querySelector('rect')).toHaveClass('text-project-teal');
  });

  it('updates the preview glyph when another icon is picked', async () => {
    renderDialog();
    const glyph = () => within(screen.getByTestId('project-preview')).getByTestId('project-folder-icon').querySelector('svg.text-white')?.innerHTML;
    const before = glyph();
    await userEvent.click(screen.getByRole('radio', { name: 'Bug' }));
    expect(glyph()).not.toBe(before);
    expect(screen.getByRole('radio', { name: 'Bug' })).toBeChecked();
  });
});

describe('ProjectFormDialog members', () => {
  const people = [
    { _id: 'u1', name: 'Olivia Owner', email: 'olivia@example.com', avatarUrl: '', jobTitle: '', role: { _id: 'r', name: 'Owner', description: '' }, joinedAt: '' },
    { _id: 'u2', name: 'Dan Developer', email: 'dan@example.com', avatarUrl: '', jobTitle: '', role: { _id: 'r', name: 'Developer', description: '' }, joinedAt: '' },
  ];

  const renderWithMembers = (project: ReturnType<typeof makeProject> | null, onSubmit = jest.fn().mockResolvedValue(undefined)) => {
    jest.spyOn(workspaceApi, 'members').mockResolvedValue(people as never);
    const value = {
      user: { _id: 'u1', name: 'Olivia Owner', email: 'olivia@example.com' },
      can: (permission: string) => permission === 'users:read',
    } as unknown as PermissionContextValue;
    render(
      <PermissionContext.Provider value={value}>
        <ProjectFormDialog open onOpenChange={jest.fn()} project={project} onSubmit={onSubmit} workspaceSlug="acme" />
      </PermissionContext.Provider>,
    );
    return onSubmit;
  };

  afterEach(() => jest.restoreAllMocks());

  it('preselects the creator and submits added members', async () => {
    const onSubmit = renderWithMembers(null);
    const input = await screen.findByRole('combobox', { name: 'Members' });
    expect(await screen.findByRole('button', { name: /Remove Olivia Owner/ })).toBeInTheDocument();

    await userEvent.click(input);
    await userEvent.type(input, 'dan');
    await userEvent.click(await screen.findByRole('option', { name: /Dan Developer/ }));

    await userEvent.type(screen.getByLabelText(/^Name/), 'Website');
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][0].members).toEqual(['u1', 'u2']);
  });

  it('removes a member and submits the remaining ids when editing', async () => {
    const project = makeProject({ name: 'Website', members: [{ _id: 'u1', name: 'Olivia Owner', email: 'olivia@example.com' }, { _id: 'u2', name: 'Dan Developer', email: 'dan@example.com' }] });
    const onSubmit = renderWithMembers(project);
    await userEvent.click(await screen.findByRole('button', { name: /Remove Dan Developer/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][0].members).toEqual(['u1']);
  });

  it('does not send members when the field is unavailable', async () => {
    const onSubmit = jest.fn().mockResolvedValue(undefined);
    render(<ProjectFormDialog open onOpenChange={jest.fn()} project={makeProject({ name: 'Website' })} onSubmit={onSubmit} />);
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty('members');
  });
});
