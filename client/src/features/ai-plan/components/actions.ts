import type { PlanContent, PlanEpic, PlanItem, PlanProject, PlanSprint, PlanSubtask } from '../types';
import {
  addEpic, addItem, addSubtask, moveEpic, moveItem, moveItemWithin, moveSprint, moveSubtask, removeEpic, updateEpic,
  removeItem, removeSubtask, updateItem, updateProject, updateSprint, updateSubtask,
} from '../lib/plan';

/** Everything a person can change in the generated plan; each call edits the draft held by `useAiProjectPlan`. */
export interface PlanActions {
  updateProject: (patch: Partial<PlanProject>) => void;
  updateSprint: (index: number, patch: Partial<Pick<PlanSprint, 'name' | 'goal'>>) => void;
  updateItem: (ref: string, patch: Partial<PlanItem>) => void;
  moveItem: (ref: string, sprintIndex: number | null) => void;
  removeItem: (ref: string) => void;
  addItem: (sprintIndex: number | null, title: string) => void;
  addSubtask: (ref: string, title: string) => void;
  updateSubtask: (ref: string, index: number, patch: Partial<PlanSubtask>) => void;
  removeSubtask: (ref: string, index: number) => void;
  moveSprint: (index: number, direction: -1 | 1) => void;
  moveItemWithin: (ref: string, direction: -1 | 1) => void;
  moveSubtask: (ref: string, index: number, direction: -1 | 1) => void;
  updateEpic: (ref: string, patch: Partial<Pick<PlanEpic, 'title' | 'description'>>) => void;
  moveEpic: (ref: string, direction: -1 | 1) => void;
  removeEpic: (ref: string) => void;
  addEpic: (title: string) => void;
  /** Puts back a whole earlier plan (Undo). */
  replace: (plan: PlanContent) => void;
}

/** Binds the pure editing helpers to a draft updater. */
export const planActions = (edit: (change: (plan: PlanContent) => PlanContent) => void): PlanActions => ({
  updateProject: patch => edit(plan => updateProject(plan, patch)),
  updateSprint: (index, patch) => edit(plan => updateSprint(plan, index, patch)),
  updateItem: (ref, patch) => edit(plan => updateItem(plan, ref, patch)),
  moveItem: (ref, sprintIndex) => edit(plan => moveItem(plan, ref, sprintIndex)),
  removeItem: ref => edit(plan => removeItem(plan, ref)),
  addItem: (sprintIndex, title) => edit(plan => addItem(plan, sprintIndex, title)),
  addSubtask: (ref, title) => edit(plan => addSubtask(plan, ref, title)),
  updateSubtask: (ref, index, patch) => edit(plan => updateSubtask(plan, ref, index, patch)),
  removeSubtask: (ref, index) => edit(plan => removeSubtask(plan, ref, index)),
  moveSprint: (index, direction) => edit(plan => moveSprint(plan, index, direction)),
  moveItemWithin: (ref, direction) => edit(plan => moveItemWithin(plan, ref, direction)),
  moveSubtask: (ref, index, direction) => edit(plan => moveSubtask(plan, ref, index, direction)),
  updateEpic: (ref, patch) => edit(plan => updateEpic(plan, ref, patch)),
  moveEpic: (ref, direction) => edit(plan => moveEpic(plan, ref, direction)),
  removeEpic: ref => edit(plan => removeEpic(plan, ref)),
  addEpic: title => edit(plan => addEpic(plan, title)),
  replace: plan => edit(() => plan),
});
