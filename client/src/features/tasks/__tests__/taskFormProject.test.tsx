import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { Project } from '@/features/projects';
import { ProjectsContext, type ProjectDirectory } from '@/features/projects/context/ProjectsContext';
import TaskFormDialog from '../components/TaskFormDialog';
import { isProjectRequired, projectNameOptions, toFormValues, validateTaskForm } from '../lib/taskForm';
import { makeTask } from './fixtures';

jest.setTimeout(30000);

const make = (name: string, archived = false): Project => ({ _id: name, name, key: name.slice(0, 3).toUpperCase(), color: 'blue', icon: 'folder', archived, sprints: [] });

describe('project rules of the task form', () => {
  it('requires a project only when asked to', () => {
    const values = { ...toFormValues(), title: 'x' };
    expect(validateTaskForm(values).project).toBeUndefined();
    expect(validateTaskForm(values, { requireProject: true }).project).toBeDefined();
    expect(validateTaskForm({ ...values, project: '  ' }, { requireProject: true }).project).toBeDefined();
    expect(validateTaskForm({ ...values, project: 'Web' }, { requireProject: true }).project).toBeUndefined();
  });

  it('requires a project for new tasks and for tasks that already have one, not for legacy projectless tasks', () => {
    expect(isProjectRequired(null)).toBe(true);
    expect(isProjectRequired(makeTask({ project: 'Web' }))).toBe(true);
    expect(isProjectRequired(makeTask({ project: '' }))).toBe(false);
    expect(isProjectRequired(makeTask({ project: '   ' }))).toBe(false);
  });

  it('lists non-archived project names sorted, without duplicates', () => {
    expect(projectNameOptions([make('Web'), make('App'), make('Old', true)])).toEqual(['App', 'Web']);
    expect(projectNameOptions([make('Web')], ['Web', undefined, ''])).toEqual(['Web']);
  });

  it('keeps an archived or legacy name selectable', () => {
    expect(projectNameOptions([make('Web'), make('Old', true)], ['Old', ' Legacy '])).toEqual(['Legacy', 'Old', 'Web']);
  });
});

describe('TaskFormDialog project field', () => {
  const baseProps = { open: true, onOpenChange: jest.fn(), tasks: [] };
  const directory = (slug: string): ProjectDirectory => ({ slug, projects: [], loading: false, byName: () => undefined, reload: async () => undefined });

  it('refuses to create a task without a project and shows the field error', async () => {
    const onSubmit = jest.fn().mockResolvedValue({});
    render(<TaskFormDialog {...baseProps} projects={[make('Web')]} onSubmit={onSubmit} defaults={{ title: 'No project' }} />);
    expect(screen.getByRole('combobox', { name: 'Project' })).toHaveTextContent('Select a project');

    await userEvent.click(screen.getByRole('button', { name: 'Create task' }));
    expect(await screen.findByText('Select a project.')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('combobox', { name: 'Project' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Web' }));
    expect(screen.queryByText('Select a project.')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Create task' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ project: 'Web' });
  });

  it('preselects the project from the defaults and hides archived projects', async () => {
    render(<TaskFormDialog {...baseProps} projects={[make('Web'), make('Old', true)]} onSubmit={jest.fn()} defaults={{ title: 'x', project: 'Web' }} />);
    const select = screen.getByRole('combobox', { name: 'Project' });
    expect(select).toHaveTextContent('Web');
    await userEvent.click(select);
    expect(await screen.findByRole('option', { name: 'Web' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Old' })).not.toBeInTheDocument();
  });

  it('keeps the archived project of an edited task as an option', async () => {
    const task = makeTask({ project: 'Old' });
    render(<TaskFormDialog {...baseProps} projects={[make('Web'), make('Old', true)]} task={task} onSubmit={jest.fn()} />);
    const select = screen.getByRole('combobox', { name: 'Project' });
    expect(select).toHaveTextContent('Old');
    await userEvent.click(select);
    expect(await screen.findByRole('option', { name: 'Old' })).toBeInTheDocument();
  });

  it('lets a legacy task without project be saved without choosing one', async () => {
    const onSubmit = jest.fn().mockResolvedValue({});
    render(<TaskFormDialog {...baseProps} projects={[make('Web')]} task={makeTask({ project: '' })} onSubmit={onSubmit} />);
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
  });

  it('points to the projects page and blocks submit when the workspace has no project', () => {
    render(
      <MemoryRouter>
        <ProjectsContext.Provider value={directory('acme')}>
          <TaskFormDialog {...baseProps} projects={[]} onSubmit={jest.fn()} defaults={{ title: 'x' }} />
        </ProjectsContext.Provider>
      </MemoryRouter>,
    );
    expect(screen.queryByRole('combobox', { name: 'Project' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to projects' })).toHaveAttribute('href', '/acme/projects');
    expect(screen.getByRole('button', { name: 'Create task' })).toBeDisabled();
    expect(screen.getByText('Create a project before adding a task.')).toBeInTheDocument();
  });
});
