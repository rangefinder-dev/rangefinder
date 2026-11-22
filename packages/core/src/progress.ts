import type { Task } from './slice.js';
import { isTeamDone } from './stage.js';

export type SliceProgress = { total: number; teamDone: number };

export function sliceProgress(tasks: readonly Pick<Task, 'stage'>[]): SliceProgress {
  return { total: tasks.length, teamDone: tasks.filter((t) => isTeamDone(t.stage)).length };
}
