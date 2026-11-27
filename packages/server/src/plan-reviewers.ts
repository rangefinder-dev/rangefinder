import type { Deps } from '@rangefinder-dev/compose';
import {
  brief,
  hasVisibleCharacter,
  MAX_NO_REVIEWER_WHY,
  MAX_REVIEWER_NAME,
  type Plan,
  type PlanReviewerSuggestions,
  type RiskTier,
  taskTier,
  tierSaid,
} from '@rangefinder-dev/core';
import { MAX_AUTHOR_PATHS, PortUnavailableError } from '@rangefinder-dev/ports';

/**
 * A named reviewer for each task, decided when the plan is approved: before the work starts,
 * not found afterwards. The approving person names one for each medium and high task. A high
 * task may be left without one only with a line saying why (the owner's rule: ask for a
 * comment, never prevent), so an approval is never blocked. Low-tier tasks need none.
 */

/** What an approval says of reviewers: a name for a task, or why a task has none. By the plan's task id. */
export interface ReviewersSaid {
  reviewers?: Readonly<Record<string, string>> | undefined;
  noReviewer?: Readonly<Record<string, string>> | undefined;
}

/** One medium or high task and who reviews it: a name, or none, with the approver's reason where given. */
export interface NamedReviewer {
  taskId: string;
  tier: RiskTier;
  name: string | null;
  why: string | null;
}

/** Why the reviewers an approval names cannot be taken as they are. */
export class ReviewersRefused extends Error {
  constructor(
    readonly code: 'reviewer_reason_needed' | 'reviewer_for_unknown_task',
    readonly reason: string,
    /** The tasks that need a name or a reason. */
    readonly tasks: string[],
  ) {
    super(`${code}: ${reason}`);
    this.name = 'ReviewersRefused';
  }
}

/** One line of at most `max` characters with something in it that can be seen, or null. */
const said = (text: string | undefined, max: number): string | null =>
  hasVisibleCharacter(text) ? brief((text ?? '').replace(/[\p{Cf}\p{Zl}\p{Zp}]+/gu, ' '), max) : null;

/**
 * The reviewer of each medium and high task, from what the approval says. Refused, with nothing
 * written, when it names a task the plan does not have, or leaves a high task with neither a
 * name nor a reason that can be seen (`hasVisibleCharacter`, the rule every reason goes by).
 * With the reason, it stands: approval is never blocked.
 */
export function settleReviewers(plan: Plan, approval: ReviewersSaid = {}): NamedReviewer[] {
  const ids = new Set(plan.tasks.map((task) => task.id));
  const stray = [...Object.keys(approval.reviewers ?? {}), ...Object.keys(approval.noReviewer ?? {})].filter(
    (id) => !ids.has(id),
  );
  if (stray.length > 0) {
    throw new ReviewersRefused(
      'reviewer_for_unknown_task',
      `A reviewer was sent for ${stray.length === 1 ? 'a task' : 'tasks'} this plan does not have (${stray
        .slice(0, 5)
        .map((id) => brief(id, 40))
        .join(
          ', ',
        )}): the plan has changed since the page was read. Nothing was created. Read the plan again.`,
      stray.slice(0, 20),
    );
  }
  const named: NamedReviewer[] = [];
  const seen = new Set<string>();
  for (const task of plan.tasks) {
    if (seen.has(task.id)) continue;
    seen.add(task.id);
    const { tier } = taskTier(task);
    if (tier === 'low') continue;
    const name = said(approval.reviewers?.[task.id], MAX_REVIEWER_NAME);
    const why = name === null ? said(approval.noReviewer?.[task.id], MAX_NO_REVIEWER_WHY) : null;
    named.push({ taskId: task.id, tier, name, why });
  }
  const asked = named.filter((one) => one.tier === 'high' && one.name === null && one.why === null);
  if (asked.length > 0) {
    const which = asked.slice(0, 5).map((one) => brief(one.taskId, 40));
    throw new ReviewersRefused(
      'reviewer_reason_needed',
      `${asked.length === 1 ? `Task ${which[0]} is` : `Tasks ${which.join(', ')}${asked.length > 5 ? ' and others' : ''} are`} high risk and ${
        asked.length === 1 ? 'has' : 'have'
      } no named reviewer. Name the person who will review ${asked.length === 1 ? 'it' : 'each'}, or say in a line why nobody is named: with either, the plan is approved. Nothing was created.`,
      asked.map((one) => one.taskId).slice(0, 50),
    );
  }
  return named;
}

const NONE = 'none named';

/** The lines an approval note keeps the reviewers in. None when no task is medium or high. */
export function reviewerNoteLines(named: readonly NamedReviewer[]): string[] {
  if (named.length === 0) return [];
  return [
    'Reviewers:',
    ...named.map(
      (one) =>
        `  ${one.taskId} (${one.tier}): ${one.name ?? (one.why === null ? NONE : `${NONE}. Why: ${one.why}`)}`,
    ),
  ];
}

/**
 * The same in the words of a gate-log line, one part for each task. A line of the log holds only
 * so much, so a reason is cut here; the approval note has all of it.
 */
export function reviewerLogParts(named: readonly NamedReviewer[]): string[] {
  return named.map(
    (one) =>
      `${one.taskId} (${one.tier}) ${
        one.name ?? (one.why === null ? NONE : `${NONE}, because: ${brief(one.why, 160)}`)
      }`,
  );
}

const LINE = /^ {2}([A-Za-z0-9._-]{1,40}) \((low|medium|high)\): (.+)$/;

/** The reviewers an approval note keeps, read back from the lines `reviewerNoteLines` wrote. */
export function readReviewers(note: string): NamedReviewer[] {
  const lines = note.split('\n');
  const start = lines.indexOf('Reviewers:');
  if (start === -1) return [];
  const named: NamedReviewer[] = [];
  for (const line of lines.slice(start + 1)) {
    const found = LINE.exec(line);
    if (!found) break;
    const [, taskId = '', tier = 'low', rest = ''] = found;
    const none = rest === NONE || rest.startsWith(`${NONE}. Why: `);
    const why = rest.startsWith(`${NONE}. Why: `) ? rest.slice(`${NONE}. Why: `.length) : '';
    named.push({
      taskId,
      tier: tier as RiskTier,
      name: none ? null : rest.slice(0, MAX_REVIEWER_NAME),
      why: why === '' ? null : why.slice(0, MAX_NO_REVIEWER_WHY),
    });
    if (named.length === 100) break;
  }
  return named;
}

const oneLine = (text: string | undefined, max: number): string | null => said(text, max);

/**
 * What a task's ticket says beyond what changes: its tier and reason, its reviewer, whether it
 * is dark and behind which flag, how it is verified, any change to stored data with its
 * rollback, and any step made by hand at deployment. What the plan does not say is "not said":
 * nothing is made up for it.
 */
export function ticketLines(
  plan: Pick<Plan, 'flag'>,
  task: Plan['tasks'][number],
  named: readonly NamedReviewer[] | null,
): string[] {
  const tier = taskTier(task);
  const reviewer = named?.find((one) => one.taskId === task.id);
  const flag = plan.flag === null ? null : oneLine(plan.flag.name, 120);
  const stored = task.storedData;
  const what = oneLine(stored?.what, 300);
  const rollback = oneLine(stored?.rollback, 300);
  return [
    `Risk: ${tierSaid(tier)}. ${
      tier.reason === null
        ? tier.mapped
          ? 'The plan gives no reason.'
          : 'No reason given.'
        : `Reason: ${brief(tier.reason, 300)}`
    }`,
    `Reviewer: ${
      tier.tier === 'low'
        ? 'none needed (low risk: the automated review, and a person samples)'
        : named === null
          ? 'not yet named'
          : (reviewer?.name ?? (reviewer?.why ? `${NONE}. Why: ${reviewer.why}` : NONE))
    }`,
    task.mergesDark
      ? flag === null
        ? 'Dark: yes. Flag: not said'
        : `Dark: yes, behind the flag ${flag}`
      : `Dark: no, it is visible as soon as it deploys. Flag: ${flag ?? 'not said'}`,
    `Verified by: ${oneLine(task.verify, 600) ?? 'not said'}`,
    stored === undefined
      ? 'Stored data: not said'
      : stored.changes
        ? `Stored data: changes. ${what ?? 'What changes is not said.'} Rollback: ${rollback ?? 'not said'}`
        : 'Stored data: no change',
    `Manual deployment step: ${oneLine(task.manualDeployStep, 600) ?? 'none said'}`,
  ];
}

/** How many tasks of one plan are asked about: a plan holds at most a hundred. */
const MAX_TASKS_ASKED = 20;

/**
 * Who has changed the files of each medium and high task lately: commit authors, with a count,
 * from source control through its port. Bounded: so many tasks, so many paths of each, so many
 * commits of each path, and five names. Nothing where source control is not connected, and the
 * answer says so. These are names from commit history: they go to the plan's page for the
 * person approving, and are read by nothing else.
 */
export async function suggestReviewers(
  deps: Pick<Deps, 'sourceControl'>,
  plan: Plan,
): Promise<PlanReviewerSuggestions> {
  const wanted = plan.tasks
    .map((task) => ({ task, tier: taskTier(task).tier }))
    .filter((one) => one.tier !== 'low');
  const none = (note: string | null) =>
    wanted.map(({ task, tier }) => ({ taskId: task.id, tier, suggestions: [], commitsRead: 0, note }));
  const sourceControl = deps.sourceControl;
  if (!sourceControl?.recentAuthors) {
    return {
      connected: false,
      note: 'Source control is not connected, so nobody can be suggested from who changed these files. Type a name.',
      tasks: none(null),
    };
  }
  const tasks: PlanReviewerSuggestions['tasks'] = [];
  for (const [index, { task, tier }] of wanted.entries()) {
    const base = { taskId: task.id, tier, suggestions: [], commitsRead: 0 };
    const files = task.files ?? [];
    if (index >= MAX_TASKS_ASKED) {
      tasks.push({ ...base, note: 'Not looked up: suggestions are made for the first 20 tasks only.' });
      continue;
    }
    if (files.length === 0) {
      tasks.push({ ...base, note: 'The plan names no files for this task, so there is nothing to go by.' });
      continue;
    }
    try {
      const found = await sourceControl.recentAuthors(task.repo, files.slice(0, MAX_AUTHOR_PATHS));
      if (found === null) {
        tasks.push({ ...base, note: `${brief(task.repo, 100)} is not a repo that can be read here.` });
      } else if (found.authors.length === 0) {
        tasks.push({ ...base, note: 'Nobody is recorded as having changed these files lately.' });
      } else {
        tasks.push({
          ...base,
          suggestions: found.authors,
          commitsRead: found.commitsRead,
          note:
            found.truncated || files.length > MAX_AUTHOR_PATHS
              ? 'Only part of the history was read, so the counts may be short.'
              : null,
        });
      }
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      tasks.push({ ...base, note: 'Source control could not be reached, so nobody is suggested.' });
    }
  }
  return { connected: true, note: null, tasks };
}
