import type { Deps } from '@rangefinder-dev/compose';
import {
  brief,
  hasVisibleCharacter,
  looksLikeGroup,
  MAX_NO_REVIEWER_WHY,
  MAX_REVIEWER_NAME,
  type Plan,
  type PlanReviewerSuggestions,
  type RiskTier,
  taskTier,
  tierSaid,
} from '@rangefinder-dev/core';
import { MAX_AUTHOR_PATHS, PortUnavailableError } from '@rangefinder-dev/ports';
import { recordedLogin } from '@rangefinder-dev/review';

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
  /** Why this person, by task id. Asked for and never required: a name with no reason is kept as it is. */
  because?: Readonly<Record<string, string>> | undefined;
  /** A second reviewer for a high task, by task id. A seat that may stay empty. */
  second?: Readonly<Record<string, string>> | undefined;
  /** Tasks whose named reviewers the approving person says are each one person, whatever the words read as. */
  onePerson?: readonly string[] | undefined;
}

/** One medium or high task and who reviews it: a name, or none, with the approver's reason where given. */
export interface NamedReviewer {
  taskId: string;
  tier: RiskTier;
  name: string | null;
  why: string | null;
  /** Why this person was named. Left out when no reason was given. */
  because?: string;
  /** The second reviewer of a high task. Left out when none was named. */
  second?: string;
}

/** Why the reviewers an approval names cannot be taken as they are. */
export class ReviewersRefused extends Error {
  constructor(
    readonly code:
      | 'reviewer_reason_needed'
      | 'reviewer_for_unknown_task'
      | 'reviewer_is_group'
      | 'second_reviewer_same'
      | 'second_reviewer_needs_first',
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
  const stray = [
    ...Object.keys(approval.reviewers ?? {}),
    ...Object.keys(approval.noReviewer ?? {}),
    ...Object.keys(approval.because ?? {}),
    ...Object.keys(approval.second ?? {}),
  ].filter((id) => !ids.has(id));
  if (stray.length > 0) {
    const which = [...new Set(stray)];
    throw new ReviewersRefused(
      'reviewer_for_unknown_task',
      `A reviewer, or a reason for none, was sent for ${which.length === 1 ? 'a task' : 'tasks'} this plan does not have: ${which
        .slice(0, 5)
        .map((id) => brief(id, 40))
        .join(
          ', ',
        )}${which.length > 5 ? ' and others' : ''}. The plan has changed since the page was read. Nothing was written: no task was created and the plan was not approved. Read the plan again and name the reviewers there.`,
      which.slice(0, 20),
    );
  }
  const named: NamedReviewer[] = [];
  const groups: string[] = [];
  const secondAlone: string[] = [];
  const secondSame: string[] = [];
  const seen = new Set<string>();
  for (const task of plan.tasks) {
    if (seen.has(task.id)) continue;
    seen.add(task.id);
    const { tier } = taskTier(task);
    if (tier === 'low') continue;
    const name = markless(said(approval.reviewers?.[task.id], MAX_REVIEWER_NAME));
    const why = name === null ? said(approval.noReviewer?.[task.id], MAX_NO_REVIEWER_WHY) : null;
    const because = name === null ? null : markless(said(approval.because?.[task.id], MAX_NO_REVIEWER_WHY));
    // The second seat is for a high task only; for any other it is not kept.
    const second = tier === 'high' ? markless(said(approval.second?.[task.id], MAX_REVIEWER_NAME)) : null;
    if (second !== null && name === null) secondAlone.push(task.id);
    if (second !== null && name !== null && sameWho(name, second)) secondSame.push(task.id);
    const one = approval.onePerson?.includes(task.id) === true;
    if (!one && name !== null && looksLikeGroup(name)) groups.push(task.id);
    if (!one && second !== null && looksLikeGroup(second)) groups.push(task.id);
    named.push({
      taskId: task.id,
      tier,
      name,
      why,
      ...(because === null ? {} : { because }),
      ...(second === null || name === null ? {} : { second }),
    });
  }
  const refuse = (code: ReviewersRefused['code'], tasks: string[], reason: string): never => {
    throw new ReviewersRefused(code, reason, [...new Set(tasks)].slice(0, 50));
  };
  if (groups.length > 0) {
    const which = [...new Set(groups)].slice(0, 5).map((id) => brief(id, 40));
    refuse(
      'reviewer_is_group',
      groups,
      `${which.length === 1 ? `The reviewer named for task ${which[0]} reads` : `The reviewers named for tasks ${which.join(', ')} read`} as a team or a group. A reviewer is one person who knows that code, and a group is nobody in particular. Name one person, say that the name is one person (a surname can read as a group), or say in a line why nobody is named: with any, the plan is approved. Nothing was created.`,
    );
  }
  if (secondAlone.length > 0) {
    refuse(
      'second_reviewer_needs_first',
      secondAlone,
      `A second reviewer was named for a task that has no first reviewer. Name the first reviewer, or leave the second out. Nothing was created.`,
    );
  }
  if (secondSame.length > 0) {
    refuse(
      'second_reviewer_same',
      secondSame,
      `The second reviewer of a task is the same person as the first. A second reviewer is a second person: name someone else, or leave the seat empty. Nothing was created.`,
    );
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

/**
 * A reason or a second name is kept in the same line as the name, after these marks. So that a
 * typed text can never carry a mark of its own, one is taken out of what is typed.
 */
const BECAUSE = '. Because: ';
const SECOND = '. Second: ';
function markless(text: string | null): string | null {
  return text === null ? null : text.replace(/\. (Because|Second): /g, ' $1: ');
}
/** Whether two spellings are the same person: by the account when both have one, otherwise by the name. */
function sameWho(a: string, b: string): boolean {
  const one = recordedLogin(a);
  const two = recordedLogin(b);
  if (one !== null && two !== null) return one === two;
  const plain = (name: string) => name.toLowerCase().replace(/\s+/g, ' ').trim();
  return plain(a) === plain(b);
}

const NONE = 'none named';
const NAMED = 'named: ';
/**
 * A name as the note keeps it: as typed, unless it would read back as "none named" (or as this
 * very mark), when it is marked as a name. Nobody is made "no reviewer" by what they typed in the
 * name box: the reason for no reviewer comes only from its own field.
 */
const nameWritten = (name: string): string =>
  name === NONE || name.startsWith(`${NONE}. Why: `) || name.startsWith(NAMED) ? `${NAMED}${name}` : name;

const REASONS = 'Why these reviewers:';
const SECONDS = 'Second reviewers:';

/**
 * The lines an approval note keeps the reviewers in. None when no task is medium or high.
 *
 * The block "Reviewers:" holds only a name (or none) for each task, as it always did: a reader
 * from before reasons and second seats stops at the first line that is not one of those, so the
 * reasons and second reviewers come after it, in sections of their own, and it never meets them.
 */
export function reviewerNoteLines(named: readonly NamedReviewer[]): string[] {
  if (named.length === 0) return [];
  const reasons = named.filter((one) => one.name !== null && one.because !== undefined);
  const seconds = named.filter((one) => one.name !== null && one.second !== undefined);
  return [
    'Reviewers:',
    ...named.map(
      (one) =>
        `  ${one.taskId} (${one.tier}): ${
          one.name === null ? (one.why === null ? NONE : `${NONE}. Why: ${one.why}`) : nameWritten(one.name)
        }`,
    ),
    ...(reasons.length === 0 ? [] : [REASONS, ...reasons.map((one) => `  ${one.taskId}: ${one.because}`)]),
    ...(seconds.length === 0 ? [] : [SECONDS, ...seconds.map((one) => `  ${one.taskId}: ${one.second}`)]),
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
        one.name === null
          ? one.why === null
            ? NONE
            : `${NONE}, because: ${brief(one.why, 160)}`
          : `${one.name}${one.because === undefined ? '' : `, because: ${brief(one.because, 160)}`}${one.second === undefined ? '' : `, second reviewer ${one.second}`}`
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
    // What follows the name, after the marks `reviewerNoteLines` wrote: a reason, then a second reviewer.
    const whole = rest.startsWith(NAMED) ? rest.slice(NAMED.length) : rest;
    const secondAt = none ? -1 : whole.indexOf(SECOND);
    const head = secondAt === -1 ? whole : whole.slice(0, secondAt);
    const second = secondAt === -1 ? '' : whole.slice(secondAt + SECOND.length);
    const becauseAt = none ? -1 : head.indexOf(BECAUSE);
    const nameText = becauseAt === -1 ? head : head.slice(0, becauseAt);
    const because = becauseAt === -1 ? '' : head.slice(becauseAt + BECAUSE.length);
    named.push({
      taskId,
      tier: tier as RiskTier,
      name: none ? null : nameText.slice(0, MAX_REVIEWER_NAME),
      why: why === '' ? null : why.slice(0, MAX_NO_REVIEWER_WHY),
      ...(because === '' ? {} : { because: because.slice(0, MAX_NO_REVIEWER_WHY) }),
      ...(second === '' ? {} : { second: second.slice(0, MAX_REVIEWER_NAME) }),
    });
    if (named.length === 100) break;
  }
  return withSections(named, lines.slice(start + 1 + countBlock(lines, start)));
}

/** How many lines the "Reviewers:" block holds: the ones of the form it has always had. */
function countBlock(lines: readonly string[], start: number): number {
  let n = 0;
  for (const line of lines.slice(start + 1)) {
    if (!LINE.test(line) || n === 100) break;
    n += 1;
  }
  return n;
}

const SECTION_LINE = /^ {2}([A-Za-z0-9._-]{1,40}): (.+)$/;

/**
 * The reasons and second reviewers kept after the block, by task. A note written with them inside
 * the name's own line (the first form) was read above and stands; these sections add to it, and
 * never take away or change a name.
 */
function withSections(named: NamedReviewer[], after: readonly string[]): NamedReviewer[] {
  let into: 'because' | 'second' | null = null;
  const found: { because: Map<string, string>; second: Map<string, string> } = {
    because: new Map(),
    second: new Map(),
  };
  for (const line of after) {
    if (line === REASONS) into = 'because';
    else if (line === SECONDS) into = 'second';
    else {
      const one = into === null ? null : SECTION_LINE.exec(line);
      if (into === null || !one) break;
      if (!found[into].has(one[1] ?? '')) found[into].set(one[1] ?? '', one[2] ?? '');
    }
  }
  return named.map((one) => {
    const because = found.because.get(one.taskId);
    const second = found.second.get(one.taskId);
    if (one.name === null) return one;
    return {
      ...one,
      ...(because !== undefined && one.because === undefined
        ? { because: because.slice(0, MAX_NO_REVIEWER_WHY) }
        : {}),
      ...(second !== undefined && one.second === undefined
        ? { second: second.slice(0, MAX_REVIEWER_NAME) }
        : {}),
    };
  });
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
    ...(reviewer?.because === undefined ? [] : [`Why that reviewer: ${brief(reviewer.because, 300)}`]),
    ...(reviewer?.second === undefined ? [] : [`Second reviewer: ${brief(reviewer.second, 120)}`]),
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

/**
 * The most paths read for one set of suggestions, over every task of the plan. With GitHub a
 * path is one request, so one press of "Approve this plan" costs at most this many.
 */
export const MAX_SUGGESTION_PATHS = 30;
/** How many tasks are asked about at once. */
const TASKS_AT_ONCE = 3;
/** How long one plan's suggestions are kept: a page, its reload and a second look cost one reading. */
export const SUGGESTIONS_KEPT_MS = 60_000;
const MAX_KEPT = 50;

type Kept = { at: number; answer: Promise<PlanReviewerSuggestions> };
/** What was answered lately, for each source control, by the plan's hash. Held in memory only. */
const kept = new WeakMap<object, Map<string, Kept>>();

/**
 * Who has changed the files of each medium and high task lately: commit authors, with a count,
 * from source control through its port.
 *
 * Bounded hard: at most MAX_SUGGESTION_PATHS paths are read for one plan, the first files of
 * each task in the plan's order (at most MAX_AUTHOR_PATHS of a task); a task whose files were
 * not all read, or not read at all, says how many were not looked at. Tasks are asked about a
 * few at a time. The answer for one plan (by its hash) is kept for a minute, so reading it
 * three times in a row costs one reading; an answer in which source control could not be
 * reached is not kept.
 *
 * Nothing where source control is not connected, and the answer says so. These are names from
 * commit history: they go to the plan's page for the person approving, and are read by nothing else.
 */
export async function suggestReviewers(
  deps: Pick<Deps, 'sourceControl'> & Partial<Pick<Deps, 'clock'>>,
  plan: Plan,
  /** The plan's hash: what a kept answer is known by. Left out, nothing is kept. */
  hash?: string,
): Promise<PlanReviewerSuggestions> {
  const sourceControl = deps.sourceControl;
  if (!sourceControl?.recentAuthors || hash === undefined) return readSuggestions(deps, plan);
  const now = deps.clock?.now().getTime() ?? Date.now();
  let held = kept.get(sourceControl);
  if (!held) {
    held = new Map();
    kept.set(sourceControl, held);
  }
  const before = held.get(hash);
  if (before && now - before.at < SUGGESTIONS_KEPT_MS && now >= before.at) return before.answer;
  const answer = readSuggestions(deps, plan);
  const entry: Kept = { at: now, answer };
  held.delete(hash);
  held.set(hash, entry);
  if (held.size > MAX_KEPT) {
    const oldest = held.keys().next().value;
    if (oldest !== undefined) held.delete(oldest);
  }
  // Only a whole answer is kept: one that failed, or could not reach source control, is asked for again.
  const forget = () => {
    if (held?.get(hash) === entry) held.delete(hash);
  };
  try {
    const read = await answer;
    if (read.tasks.some((task) => task.note === UNREACHED)) forget();
    return read;
  } catch (error) {
    forget();
    throw error;
  }
}

const UNREACHED = 'Source control could not be reached, so nobody is suggested.';
const files = (count: number): string => `${count} ${count === 1 ? 'file' : 'files'}`;

async function readSuggestions(
  deps: Pick<Deps, 'sourceControl'>,
  plan: Plan,
): Promise<PlanReviewerSuggestions> {
  const wanted = plan.tasks
    .map((task) => ({ task, tier: taskTier(task).tier }))
    .filter((one) => one.tier !== 'low');
  const sourceControl = deps.sourceControl;
  if (!sourceControl?.recentAuthors) {
    return {
      connected: false,
      note: 'Source control is not connected, so nobody can be suggested from who changed these files. Type a name.',
      tasks: wanted.map(({ task, tier }) => ({
        taskId: task.id,
        tier,
        suggestions: [],
        commitsRead: 0,
        note: null,
      })),
    };
  }
  // Which files of which task are read is settled first, in the plan's order, within the bound.
  let left = MAX_SUGGESTION_PATHS;
  const asks = wanted.map(({ task, tier }) => {
    const named = task.files ?? [];
    const read = named.slice(0, Math.min(MAX_AUTHOR_PATHS, left));
    left -= read.length;
    return { task, tier, named, read };
  });
  const one = async ({ task, tier, named, read }: (typeof asks)[number]) => {
    const base = { taskId: task.id, tier, suggestions: [], commitsRead: 0 };
    if (named.length === 0) {
      return { ...base, note: 'The plan names no files for this task, so there is nothing to go by.' };
    }
    if (read.length === 0) {
      return {
        ...base,
        note: `Not looked up: at most ${MAX_SUGGESTION_PATHS} files are read for one plan, and the tasks before this one used them. Type a name.`,
      };
    }
    const skipped = named.length - read.length;
    const notLooked = skipped > 0 ? ` ${skipped} of its ${files(named.length)} were not looked at.` : '';
    try {
      const found = await sourceControl.recentAuthors?.(task.repo, read);
      if (found === null || found === undefined) {
        return { ...base, note: `${brief(task.repo, 100)} is not a repo that can be read here.` };
      }
      if (found.authors.length === 0) {
        return {
          ...base,
          note:
            skipped > 0
              ? `Nobody is recorded as having changed the ${files(read.length)} looked at.${notLooked}`
              : 'Nobody is recorded as having changed these files lately.',
        };
      }
      const cut = found.truncated ? 'Only part of the history was read, so the counts may be short.' : '';
      return {
        ...base,
        suggestions: found.authors,
        commitsRead: found.commitsRead,
        note: `${cut}${notLooked}`.trim() || null,
      };
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      return { ...base, note: UNREACHED };
    }
  };
  const tasks: PlanReviewerSuggestions['tasks'] = [];
  for (let at = 0; at < asks.length; at += TASKS_AT_ONCE) {
    tasks.push(...(await Promise.all(asks.slice(at, at + TASKS_AT_ONCE).map(one))));
  }
  return { connected: true, note: null, tasks };
}

/** What an existing task's ticket says of its reviewer, as far as the approval notes record it. */
export type TicketSaid = { kind: 'named'; name: string } | { kind: 'none' } | { kind: 'unrecorded' };

/** One existing task whose ticket says something else of its reviewer than the approval now names. */
export interface TicketDiffers {
  key: string;
  ref: string;
  was: TicketSaid;
  /** The reviewer the approval now names. Null when it names nobody. */
  now: string | null;
}

const TICKETS = 'Tickets not changed:';
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * What the ticket of an existing task says of its reviewer. A ticket is written once, when its
 * task is created, and never again. So: what an approval note carried forward about it
 * (`ticketNoteLines`), or else what the oldest approval that lists the task named for it. Where
 * no approval records it (two people approving at the same moment, or a task made before
 * reviewers were named), it is not recorded, and that is what is said.
 * `approvals` are the approval notes of the slice, the one written last first.
 */
export function ticketSaid(approvals: readonly string[], key: string, ref: string): TicketSaid {
  const head = `^ {2}${escaped(key)} \\(${escaped(ref)}\\)`;
  const carried = new RegExp(`${head} says Reviewer: (.+)$`, 'm');
  const unknown = new RegExp(`${head}: what it says of a reviewer is not recorded$`, 'm');
  for (const text of approvals) {
    const block = text.indexOf(`\n${TICKETS}\n`);
    if (block === -1) continue;
    const lines = text.slice(block);
    const found = carried.exec(lines)?.[1];
    if (found !== undefined) return found === NONE ? { kind: 'none' } : { kind: 'named', name: found };
    if (unknown.test(lines)) return { kind: 'unrecorded' };
  }
  const listed = new RegExp(`${head}(?! says |: what )`, 'm');
  const oldest = [...approvals].reverse().find((text) => listed.test(text));
  const entry = oldest === undefined ? undefined : readReviewers(oldest).find((one) => one.taskId === ref);
  if (entry === undefined) return { kind: 'unrecorded' };
  return entry.name === null ? { kind: 'none' } : { kind: 'named', name: entry.name };
}

/** The existing tasks whose ticket says another reviewer than the approval names now. Low-tier tasks need none. */
export function ticketsThatDiffer(
  approvals: readonly string[],
  existing: ReadonlyArray<{ ref: string; key: string }>,
  named: readonly NamedReviewer[],
): TicketDiffers[] {
  return existing.flatMap((task) => {
    const now = named.find((one) => one.taskId === task.ref);
    if (!now) return [];
    const was = ticketSaid(approvals, task.key, task.ref);
    const same =
      was.kind === 'named'
        ? was.name === now.name
        : was.kind === 'none'
          ? now.name === null
          : now.name === null;
    return same ? [] : [{ key: task.key, ref: task.ref, was, now: now.name }];
  });
}

/** The lines an approval note carries forward about tickets it did not change: what each still says. */
export function ticketNoteLines(differs: readonly TicketDiffers[]): string[] {
  if (differs.length === 0) return [];
  return [
    TICKETS,
    ...differs.map((one) =>
      one.was.kind === 'unrecorded'
        ? `  ${one.key} (${one.ref}): what it says of a reviewer is not recorded`
        : `  ${one.key} (${one.ref}) says Reviewer: ${one.was.kind === 'none' ? NONE : one.was.name}`,
    ),
  ];
}

/** The same read back from an approval note, with who the note names now. */
export function readTicketsThatDiffer(note: string): TicketDiffers[] {
  const at = note.indexOf(`\n${TICKETS}\n`);
  if (at === -1) return [];
  const named = readReviewers(note);
  const differs: TicketDiffers[] = [];
  for (const line of note.slice(at + TICKETS.length + 2).split('\n')) {
    const found =
      /^ {2}([A-Za-z][A-Za-z0-9_]*-\d+) \(([A-Za-z0-9._-]{1,40})\)(?: says Reviewer: (.+)|: what it says of a reviewer is not recorded)$/.exec(
        line,
      );
    if (!found) break;
    const [, key = '', ref = '', said] = found;
    differs.push({
      key,
      ref,
      was:
        said === undefined
          ? { kind: 'unrecorded' }
          : said === NONE
            ? { kind: 'none' }
            : { kind: 'named', name: said },
      now: named.find((one) => one.taskId === ref)?.name ?? null,
    });
    if (differs.length === 50) break;
  }
  return differs;
}

/** One sentence for a person: what the ticket says, what the approval names, and that the ticket was left as it is. */
export function ticketDiffersSaid(one: TicketDiffers): string {
  const key = brief(one.key, 60);
  if (one.was.kind === 'unrecorded') {
    return `${key} already existed when this approval was made, and what its ticket says of a reviewer is not recorded. The approval now names ${one.now ?? 'nobody'}. The ticket has not been changed: check it in the tracker.`;
  }
  const was = one.was.kind === 'none' ? NONE : one.was.name;
  return `${key} was created saying Reviewer: ${was}. The approval now names ${one.now ?? 'nobody'}. The ticket has not been changed: change it in the tracker if it should say ${one.now ?? 'so'}.`;
}

/** And as one line of the gate log. */
export function ticketDiffersLogged(one: TicketDiffers): string {
  const key = brief(one.key, 60);
  const was =
    one.was.kind === 'unrecorded'
      ? 'says of a reviewer what is not recorded'
      : `still says Reviewer: ${one.was.kind === 'none' ? NONE : brief(one.was.name, 80)}`;
  return `${key} ${was}; the approval names ${one.now === null ? 'nobody' : brief(one.now, 80)}. The ticket was not changed`;
}
