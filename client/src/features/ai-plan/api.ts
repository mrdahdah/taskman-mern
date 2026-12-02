import api from '@/utils/api';
import { DEFAULT_PLAN_MODEL, type AiPlan, CreatedFromPlan, PlanContent, PlanUploadOptions } from './types';

const part = (value: string) => encodeURIComponent(value);
const plansUrl = (slug: string) => `/workspaces/${part(slug)}/ai/plans`;

/** Form fields the server reads; an empty choice is left out so the server default applies. */
export const uploadFields = (options: PlanUploadOptions): [string, string][] => {
  const fields: [string, string][] = [
    ['sprintLengthWeeks', String(options.sprintLengthWeeks)],
    ['language', options.language],
  ];
  if (options.engine) fields.push(['engine', options.engine]);
  if (options.engine === 'ai') fields.push(['model', options.model ?? DEFAULT_PLAN_MODEL]);
  const optional: [string, string][] = [
    ['startDate', options.startDate.trim()],
    ['teamSize', options.teamSize.trim()],
    ['extraInstructions', options.extraInstructions.trim()],
  ];
  const destination = options.destination ?? (options.targetProjectId ? 'existing' : 'new');
  if (destination === 'new') {
    optional.unshift(['projectName', options.projectName.trim()], ['projectKey', options.projectKey.trim()]);
  } else if (options.targetProjectId) {
    optional.push(['targetProjectId', options.targetProjectId]);
  }
  const extra: [string, string][] = options.reanalyze ? [['reanalyze', 'true']] : [];
  return [...fields, ...optional.filter(([, value]) => value !== ''), ...extra];
};

export const aiPlanApi = {
  /** Uploads the document and queues the generation (202); the work continues on the server. */
  upload: async (slug: string, files: File[], options: PlanUploadOptions, signal?: AbortSignal): Promise<AiPlan> => {
    const body = new FormData();
    // Fields first, so the server has them when the file arrives
    for (const [name, value] of uploadFields(options)) body.append(name, value);
    for (const file of files) body.append('files', file);
    const { data } = await api.post(plansUrl(slug), body, {
      // Let the browser set the multipart boundary
      headers: { 'Content-Type': 'multipart/form-data' },
      signal,
    });
    return data;
  },
  /** Status and, once ready, the plan (this is what polling reads). */
  get: async (slug: string, id: string, signal?: AbortSignal): Promise<AiPlan> => {
    const { data } = await api.get(`${plansUrl(slug)}/${part(id)}`, { signal });
    return data;
  },
  /** One page of the signed-in person's plans, newest first, without their content. `before` is the id of the last plan of the previous page. */
  list: async (slug: string, page: { before?: string; limit?: number } = {}): Promise<AiPlan[]> => {
    const { data } = await api.get(plansUrl(slug), { params: page });
    return Array.isArray(data) ? data : [];
  },
  /** Saves the person's edits (validated by the server with the same rules). */
  update: async (slug: string, id: string, plan: PlanContent): Promise<AiPlan> => {
    const { data } = await api.patch(`${plansUrl(slug)}/${part(id)}`, { plan });
    return data;
  },
  /** Creates the project, or adds the plan to an existing one; omitting the target uses the destination stored at upload. */
  create: async (slug: string, id: string, targetProjectId?: string | null): Promise<CreatedFromPlan> => {
    const body = targetProjectId === undefined ? undefined : { targetProjectId };
    const { data } = await api.post(`${plansUrl(slug)}/${part(id)}/create`, body);
    return data;
  },
  /** Deletes the plan; one that is still generating is cancelled. */
  remove: async (slug: string, id: string): Promise<void> => {
    await api.delete(`${plansUrl(slug)}/${part(id)}`);
  },
};
