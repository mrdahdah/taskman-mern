import { useMemo, useState, type FormEvent } from 'react';
import { AlertCircle, ListTodo } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import type { Project } from '@/features/projects';
import { useWorkflow } from '@/features/workflow/hooks/useWorkflow';
import { stageByKey } from '@/features/workflow/lib/stages';
import type { WorkspaceMember } from '@/features/workspace';
import { Link, useInRouterContext } from 'react-router-dom';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
// Deep import: the projects index imports the tasks module back
import { useProjectDirectory } from '@/features/projects/context/ProjectsContext';
import { getApiErrorMessage } from '../api';
import { getDependencyCandidates } from '../lib/dependencies';
import { epicsOf } from '../lib/filters';
import { collectLabels } from '../lib/labels';
import {
  epicFitsProject, isProjectRequired, projectNameOptions, sprintBelongsTo, toFormValues, toTaskInput, validateTaskForm, type TaskFormErrors, type TaskFormValues,
} from '../lib/taskForm';
import type { Task, TaskInput } from '../types';
import AssigneePicker from './AssigneePicker';
import LabelInput from './LabelInput';
import TaskScrumFields from './TaskScrumFields';
import TaskFormCustomFields from '@/features/fields/components/TaskFormCustomFields';
import { useCustomFields } from '@/features/fields/hooks/useCustomFields';
import { createCustom, diffCustom, fieldsForProject, missingRequired } from '@/features/fields/lib/fields';
import type { CustomValue, CustomValues } from '@/features/fields/types';
import { useLiveHold } from '@/features/live/hooks/useLiveHold';
import { DueDate, StatusDot } from './TaskBadges';
import { PrioritySelect, StatusSelect } from './TaskSelects';

interface TaskFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Task being edited; omit to create a new one. */
  task?: Task | null;
  /** Prefilled values for new tasks (e.g. the clicked calendar day or board column). */
  defaults?: Partial<TaskFormValues>;
  /** All workspace tasks, used to pick dependencies. */
  tasks: Task[];
  onSubmit: (input: TaskInput) => Promise<unknown>;
  /** Workspace members to assign; only passed when the user can read users. */
  members?: WorkspaceMember[];
  membersLoading?: boolean;
  /** Whether the member list may be shown; otherwise only "Assign to me" is offered. */
  canListMembers?: boolean;
  currentUser?: { _id: string; name: string } | null;
  /** Workspace projects with their sprints, to plan the task into a sprint. */
  projects?: Project[];
}

const NO_PROJECTS: Project[] = [];

const fieldClass = 'h-11 sm:h-10 bg-white border border-slate-300 rounded-lg text-base sm:text-sm text-slate-900 placeholder:text-slate-400 focus-visible:border-slate-400 focus-visible:ring-0 shadow-none';

/**
 * Create / edit form shared by every task view.
 * Mount it with a `key` per task so values reset when the target changes.
 */
const TaskFormDialog = ({
  open, onOpenChange, task, defaults, tasks, onSubmit,
  members = [], membersLoading = false, canListMembers = false, currentUser, projects = NO_PROJECTS,
}: TaskFormDialogProps) => {
  const { t } = useTranslation('tasks');
  const { stages } = useWorkflow();
  const directory = useProjectDirectory();
  const inRouter = useInRouterContext();
  const [values, setValues] = useState<TaskFormValues>(() => toFormValues(task, defaults));
  const [errors, setErrors] = useState<TaskFormErrors>({});
  const [submitError, setSubmitError] = useState('');
  const [saving, setSaving] = useState(false);
  const { active: customFields } = useCustomFields();
  const [custom, setCustom] = useState<CustomValues>(() => ({ ...(task?.custom ?? {}) }));
  const [customErrors, setCustomErrors] = useState<Record<string, string>>({});
  // Unsaved edits: live updates from teammates wait instead of re-rendering the form's data underneath
  const [pristine] = useState(() => JSON.stringify([values, custom]));
  useLiveHold(open && JSON.stringify([values, custom]) !== pristine);

  const candidates = useMemo(() => getDependencyCandidates(tasks, task?._id), [tasks, task?._id]);
  // Non-archived projects; the task's own project and the current choice stay listed (archived or legacy names)
  const projectNames = useMemo(
    () => projectNameOptions(projects, [task?.project, values.project]),
    [projects, task?.project, values.project],
  );
  const projectRequired = isProjectRequired(task);
  const noProjects = projectNames.length === 0;
  const labelSuggestions = useMemo(() => collectLabels(tasks), [tasks]);
  const epics = useMemo(() => epicsOf(tasks), [tasks]);
  const isEdit = Boolean(task);

  const set = <K extends keyof TaskFormValues>(key: K, value: TaskFormValues[K]) =>
    setValues(current => ({ ...current, [key]: value }));

  /** Changing the project leaves a sprint of the old project, as the server does. */
  const setProject = (project: string) =>
    setValues(current => ({
      ...current,
      project,
      sprint: current.sprint && sprintBelongsTo(projects, project, current.sprint) ? current.sprint : '',
      // ...and an epic of another project
      epic: current.epic && epicFitsProject(epics.find(epic => epic._id === current.epic), project) ? current.epic : '',
    }));

  const toggleDependency = (id: string, checked: boolean) =>
    set('dependencies', checked ? [...values.dependencies, id] : values.dependencies.filter(dep => dep !== id));

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const nextErrors = validateTaskForm(values, { requireProject: projectRequired });
    setErrors(nextErrors);
    // Required custom fields are only enforced when a task is created (as the API does)
    const missing = isEdit ? [] : missingRequired(customFields, values.project.trim(), custom);
    setCustomErrors(Object.fromEntries(missing.map(field => [field.key, t('taskForm.required', { name: field.name })])));
    if (Object.keys(nextErrors).length > 0 || missing.length > 0) return;

    setSaving(true);
    setSubmitError('');
    try {
      const input = toTaskInput(values, task);
      const shown = fieldsForProject(customFields, values.project.trim());
      const customInput = task ? diffCustom(task.custom, { ...custom }) : createCustom(shown, custom);
      if (customInput) input.custom = customInput;
      const result = await onSubmit(input);
      if (result === null) {
        setSubmitError(t('taskForm.notSaved'));
        return;
      }
      onOpenChange(false);
    } catch (err) {
      setSubmitError(getApiErrorMessage(err, t('taskForm.saveError')));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[100dvh] max-h-[100dvh] w-full max-w-full flex-col gap-0 overflow-hidden rounded-none border border-slate-200 bg-white p-0 shadow-2xl sm:h-auto sm:max-h-[90dvh] sm:max-w-[560px] sm:rounded-xl">
        <div className="shrink-0 px-4 pt-5 pb-4 pe-12 border-b border-slate-200 sm:px-6 sm:pt-6 sm:pb-5">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center flex-shrink-0">
              <ListTodo className="w-5 h-5 text-primary" />
            </div>
            <DialogHeader className="p-0 space-y-0 min-w-0">
              <DialogTitle className="text-lg font-bold text-slate-900 leading-tight">
                {isEdit ? t('taskForm.editTitle') : t('taskForm.createTitle')}
              </DialogTitle>
              <DialogDescription className="text-sm text-slate-500 mt-1 leading-relaxed">
                {isEdit ? t('taskForm.editDescription') : t('taskForm.createDescription')}
              </DialogDescription>
            </DialogHeader>
          </div>
        </div>

        <form onSubmit={handleSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:max-h-[60vh] sm:flex-none sm:px-6 sm:py-5">
            {submitError && (
              <div role="alert" className="flex items-start gap-2 text-sm text-danger-fg bg-danger-bg border border-danger-border rounded-lg p-3">
                <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                <span>{submitError}</span>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="task-title" className="text-sm font-medium text-slate-700">
                {t('taskForm.title')} <span className="text-danger-fg">*</span>
              </Label>
              <Input
                id="task-title"
                value={values.title}
                onChange={e => set('title', e.target.value)}
                placeholder={t('taskForm.titlePlaceholder')}
                className={fieldClass}
                maxLength={140}
                aria-invalid={Boolean(errors.title)}
                aria-describedby={errors.title ? 'task-title-error' : undefined}
                autoFocus
              />
              {errors.title && <p id="task-title-error" className="text-xs text-danger-fg">{errors.title}</p>}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="task-description" className="text-sm font-medium text-slate-700">{t('taskForm.description')}</Label>
              <Textarea
                id="task-description"
                value={values.description}
                onChange={e => set('description', e.target.value)}
                placeholder={t('taskForm.descriptionPlaceholder')}
                className="min-h-24 sm:min-h-20 bg-white border border-slate-300 rounded-lg text-base sm:text-sm text-slate-900 placeholder:text-slate-400 focus-visible:border-slate-400 focus-visible:ring-0 shadow-none"
                maxLength={2000}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="task-project" className="text-sm font-medium text-slate-700">
                {t('taskForm.project')}{projectRequired && <> <span className="text-danger-fg">*</span></>}
              </Label>
              {noProjects ? (
                <p id="task-project-empty" className="text-sm text-slate-600">
                  {t('taskForm.projectEmpty')}{' '}
                  {inRouter && directory.slug ? (
                    <Link to={`/${directory.slug}/projects`} className="font-medium text-primary underline underline-offset-2">
                      {t('taskForm.projectEmptyLink')}
                    </Link>
                  ) : null}
                </p>
              ) : (
                <Select
                  value={values.project || null}
                  onValueChange={next => {
                    if (!next) return;
                    setProject(next);
                    setErrors(current => ({ ...current, project: undefined }));
                  }}
                  items={projectNames.map(name => ({ value: name, label: name }))}
                >
                  <SelectTrigger
                    id="task-project"
                    aria-label={t('taskForm.project')}
                    aria-invalid={Boolean(errors.project)}
                    aria-describedby={errors.project ? 'task-project-error' : undefined}
                    className="h-11 w-full border-slate-300 bg-white text-base text-slate-900 shadow-none sm:h-10 sm:text-sm"
                  >
                    <SelectValue placeholder={t('taskForm.projectPlaceholder')} />
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false}>
                    {projectNames.map(name => (
                      <SelectItem key={name} value={name} className="text-slate-700">{name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {errors.project && <p id="task-project-error" className="text-xs text-danger-fg">{errors.project}</p>}
            </div>

            <TaskScrumFields values={values} onChange={set} projects={projects} epics={epics} isSubtask={Boolean(task?.parent)} />

            <TaskFormCustomFields
              project={values.project}
              values={custom}
              onChange={(key: string, value: CustomValue | null) => {
                setCustom(current => {
                  const next = { ...current };
                  if (value === null) delete next[key];
                  else next[key] = value;
                  return next;
                });
                setCustomErrors(current => {
                  if (!(key in current)) return current;
                  const rest = { ...current };
                  delete rest[key];
                  return rest;
                });
              }}
              errors={customErrors}
            />

            <div className="space-y-1.5">
              <Label htmlFor="task-labels" className="text-sm font-medium text-slate-700">{t('taskForm.labels')}</Label>
              <LabelInput id="task-labels" value={values.labels} onChange={labels => set('labels', labels)} suggestions={labelSuggestions} />
            </div>

            <div className="space-y-1.5">
              <p className="text-sm font-medium text-slate-700">{t('assignee.label')}</p>
              <AssigneePicker
                value={values.assignees}
                onChange={ids => set('assignees', ids)}
                members={members}
                canListMembers={canListMembers}
                loading={membersLoading}
                current={task?.assignees ?? []}
                currentUser={currentUser}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="task-status" className="text-sm font-medium text-slate-700">{t('field.status')}</Label>
                <StatusSelect
                  id="task-status"
                  value={values.status}
                  stage={values.stage || task?.stage}
                  onChange={value => set('status', value)}
                  onStageChange={stageKey => {
                    const chosen = stageByKey(stages, stageKey);
                    if (chosen) setValues(current => ({ ...current, stage: chosen.key, status: chosen.group }));
                  }}
                  className="h-11 border-slate-300 sm:h-10"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="task-priority" className="text-sm font-medium text-slate-700">{t('field.priority')}</Label>
                <PrioritySelect id="task-priority" value={values.priority} onChange={value => set('priority', value)} className="h-11 border-slate-300 sm:h-10" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="task-start" className="text-sm font-medium text-slate-700">{t('taskForm.startDate')}</Label>
                <Input
                  id="task-start"
                  type="date"
                  value={values.startDate}
                  max={values.deadline || undefined}
                  onChange={e => set('startDate', e.target.value)}
                  className={fieldClass}
                  aria-invalid={Boolean(errors.startDate)}
                  aria-describedby={errors.startDate ? 'task-start-error' : undefined}
                />
                {errors.startDate && <p id="task-start-error" className="text-xs text-danger-fg">{errors.startDate}</p>}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="task-deadline" className="text-sm font-medium text-slate-700">
                  {t('taskForm.dueDate')} <span className="text-danger-fg">*</span>
                </Label>
                <Input
                  id="task-deadline"
                  type="date"
                  value={values.deadline}
                  min={values.startDate || undefined}
                  onChange={e => set('deadline', e.target.value)}
                  className={fieldClass}
                  aria-invalid={Boolean(errors.deadline)}
                  aria-describedby={errors.deadline ? 'task-deadline-error' : undefined}
                />
                {errors.deadline && <p id="task-deadline-error" className="text-xs text-danger-fg">{errors.deadline}</p>}
              </div>
            </div>

            <fieldset className="space-y-1.5">
              <legend className="text-sm font-medium text-slate-700">{t('taskForm.dependsOn')}</legend>
              <p className="text-xs text-slate-500">{t('taskForm.dependsHint')}</p>
              {candidates.length === 0 ? (
                <p className="text-xs text-slate-500 italic pt-1">{t('taskForm.noOtherTasks')}</p>
              ) : (
                <ul className="mt-2 max-h-40 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100">
                  {candidates.map(candidate => {
                    const checkboxId = `dep-${candidate._id}`;
                    return (
                      <li key={candidate._id} className="flex items-center gap-3 px-3 py-3 hover:bg-slate-50 sm:py-2">
                        <Checkbox
                          id={checkboxId}
                          checked={values.dependencies.includes(candidate._id)}
                          onCheckedChange={checked => toggleDependency(candidate._id, checked)}
                        />
                        <label htmlFor={checkboxId} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm text-slate-700">
                          <StatusDot status={candidate.status} />
                          <span className="truncate">{candidate.title}</span>
                        </label>
                        <DueDate deadline={candidate.deadline} completed={candidate.status === 'completed'} />
                      </li>
                    );
                  })}
                </ul>
              )}
            </fieldset>
          </div>

          <DialogFooter className="!m-0 shrink-0 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-slate-50 border-t border-slate-200 flex flex-row flex-wrap items-center justify-end gap-2 sm:gap-2 sm:px-6 sm:py-4 sm:pb-4 [&>button]:flex-1 sm:[&>button]:flex-none">
            {noProjects && projectRequired && (
              <p id="task-project-blocked" className="w-full text-xs text-slate-500 sm:me-auto sm:w-auto">{t('taskForm.projectEmptyBlocked')}</p>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              className="rounded-lg h-10 border-slate-300 text-slate-700 hover:bg-slate-100 text-sm font-medium shadow-none"
            >
              {t('actions.cancel')}
            </Button>
            <Button
              type="submit"
              disabled={saving || (noProjects && projectRequired)}
              aria-describedby={noProjects && projectRequired ? 'task-project-blocked' : undefined}
              className="rounded-lg bg-primary hover:bg-primary-hover text-white h-10 text-sm font-medium shadow-sm px-5"
            >
              {saving ? t('taskForm.saving') : isEdit ? t('taskForm.saveChanges') : t('taskForm.createTask')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default TaskFormDialog;
