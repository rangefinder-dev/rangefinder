import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { ConfigError, type Deps } from '@rangefinder-dev/compose';
import {
  brief,
  checkPlanRules,
  dataIdentifiersOf,
  type Plan,
  planHash,
  routeSaid,
  type User,
} from '@rangefinder-dev/core';
import {
  buildContextPack,
  checkPlan,
  newMarker,
  type PlanCheckReport,
  parsePlanText,
  readGuidance,
} from '@rangefinder-dev/plan';
import { GROUPED_TASKS_REFUSED, MAX_NOTE_CHARS } from '@rangefinder-dev/ports';
import {
  type ApprovalResult,
  approvePlan,
  DraftGate,
  draftPlan,
  keepPlan,
  PlanRequestError,
  ReviewersRefused,
  settleReviewers,
} from '@rangefinder-dev/server';
import { packWhys } from '@rangefinder-dev/specify';

/** Something wrong with what the person gave us: a slice that is not there, a file that is not a plan. */
export class InputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InputError';
  }
}

export interface Lines {
  out: string[];
  err: string[];
}

const MAX_PLAN_BYTES = 1_000_000;

async function sliceOrFail(deps: Deps, key: string) {
  const slice = await deps.tracker.getSlice(key);
  if (!slice) throw new InputError(`Slice ${brief(key, 60)} was not found.`);
  return slice;
}

/** The pack a driver hands to their agent to get a plan back. */
export async function contextCommand(deps: Deps, sliceKey: string, guidanceDirs: string[]): Promise<Lines> {
  const slice = await sliceOrFail(deps, sliceKey);
  const [feature, guidance, whys] = await Promise.all([
    slice.featureKey ? deps.tracker.getFeature(slice.featureKey).catch(() => null) : null,
    readGuidance(guidanceDirs),
    // Only with the Specify module on: with it off no specification is read for a pack.
    deps.config.modules.specify === true ? packWhys(deps.tracker, slice.key) : null,
  ]);
  return {
    out: [
      buildContextPack({
        slice,
        feature,
        guidance: guidance.files,
        marker: newMarker(),
        whys,
        dataIdentifiers: dataIdentifiersOf(deps.config.systems?.environmentMap),
      }).trimEnd(),
    ],
    err: guidance.problems.map((p) => `Note: ${p}`),
  };
}

/**
 * Has the configured agent read the slice's checked-out repos and write a plan, and prints it. The
 * same act as "Draft a plan" on the slice's page: nothing is kept, checked or approved by it.
 */
export async function planDraftCommand(deps: Deps, sliceKey: string): Promise<Lines> {
  // Where plans are drafted on the server, that is done from a slice's page, by a signed-in
  // person, with the server's own clones, counts and gates. This command starts none of that, and
  // must not say that drafting is not set up when it is.
  if (deps.config.plan.serverDraft !== undefined) {
    throw new ConfigError(
      'No plan was drafted. Plans are drafted on the server here (plan.serverDraft), and that is started from the slice\'s page: open the slice in the app and press "Draft a plan". This command drafts only with plan.draft, on your own machine.',
    );
  }
  let cause: unknown;
  try {
    const draft = await draftPlan(deps, sliceKey, personAtKeyboard(deps) ?? AUTOMATION, {
      gate: new DraftGate(),
      logError: (error) => {
        cause = error;
      },
    });
    return {
      out: [draft.plan],
      err: [
        `Drafted by ${brief(draft.draftedBy, 80)} in ${Math.round(draft.tookMs / 1000)} seconds, reading ${draft.repos.map((repo) => brief(repo, 80)).join(', ')}.`,
        'Not checked, not kept. Read it and change it before you check it.',
        ...draft.notices.map((notice) => `Note: ${brief(notice, 600)}`),
      ],
    };
  } catch (error) {
    if (!(error instanceof PlanRequestError)) throw error;
    if (error.code === 'slice_not_found') throw new InputError(`Slice ${brief(sliceKey, 60)} was not found.`);
    // At the terminal of whoever runs it, the agent's own short account is said: that is who can act on it.
    if (error.code === 'draft_failed' && cause !== undefined) throw cause;
    throw new ConfigError(`No plan was drafted. ${error.reason ?? error.code}`);
  }
}

export interface PlanCheckOptions {
  file: string;
  guidanceDirs: string[];
  useModel: boolean;
  json: boolean;
  /** Leave the report as a note on the slice's ticket. Without it nothing is written. */
  record?: boolean | undefined;
}

/** Checks a plan file against its slice and reports. It advises; it changes nothing. */
export async function planCheckCommand(
  deps: Deps,
  sliceKey: string,
  options: PlanCheckOptions,
): Promise<Lines> {
  const { plan, ignored } = await readPlan(options.file);
  const slice = await sliceOrFail(deps, sliceKey);
  const guidance = await readGuidance(options.guidanceDirs);
  const report = await checkPlan({
    slice,
    plan,
    guidance: guidance.files,
    agent: options.useModel ? deps.agent : null,
  });
  if (!options.useModel && report.modelPass.status === 'skipped') {
    report.modelPass = { status: 'skipped', reason: 'Turned off with --no-model.' };
  }
  const notes = guidance.problems.map((p) => `Note: ${p}`);
  if (ignored.length > 0)
    notes.push(`Note: ignored fields the plan format does not have: ${ignored.join(', ')}`);
  const text = formatReport(report, plan);
  if (options.record) {
    const writer = writerOrFail(deps);
    const on = `Recorded on ${today(deps)}.`;
    const result = await writer.upsertNote(slice.key, {
      marker: CHECK_MARKER,
      text: clip([...text, '', on].join('\n')),
      actor: personAtKeyboard(deps) ?? AUTOMATION,
    });
    if (!result) throw new InputError(`Slice ${brief(sliceKey, 60)} could not be written to.`);
    notes.push(
      result.created ? 'Recorded on the slice.' : 'Recorded on the slice, replacing the earlier report.',
    );
  }
  return { out: options.json ? [JSON.stringify(report, null, 2)] : text, err: notes };
}

const CHECK_MARKER = 'plan-check';

function writerOrFail(deps: Deps) {
  if (!deps.trackerWriter) {
    throw new ConfigError(
      'Writing to the tracker is switched off: set tracker.writes.enabled to true in the config to allow it.',
    );
  }
  return deps.trackerWriter;
}

/** When nobody is signed in at the keyboard (a pipeline), what is written says so instead of naming a person. */
export const AUTOMATION: User = {
  id: 'rangefinder',
  name: 'an automated run',
  email: 'rangefinder@localhost.invalid',
};

/** The person running the command, when the config names one. A pipeline has nobody. */
export function personAtKeyboard(deps: Deps): User | null {
  return deps.config.identity.kind === 'local' ? deps.config.identity.user : null;
}

const today = (deps: Deps): string => deps.clock.now().toISOString().slice(0, 10);
/** A note has a size limit; a report that long is cut and says so, never refused. */
const clip = (text: string): string =>
  text.length <= MAX_NOTE_CHARS
    ? text
    : `${text.slice(0, MAX_NOTE_CHARS - 40)}\n(cut: the report was too long)`;

export interface PlanTasksOptions {
  file: string;
  /** Create the tasks. Without it the command only shows what it would create. */
  apply: boolean;
  /** `--reviewer T1=Name`, as given: the reviewer the approving person names for a task. */
  reviewers?: readonly string[] | undefined;
  /** `--no-reviewer T1=why`, as given: why a task is left without a named reviewer. */
  noReviewers?: readonly string[] | undefined;
  /** `--reviewer-why T1=words`, as given: why the person named for a task is the one. */
  reviewerWhys?: readonly string[] | undefined;
  /** `--second-reviewer T1=Name`, as given: the second reviewer of a high task. */
  secondReviewers?: readonly string[] | undefined;
  /** `--one-person T1`, as given: the named reviewer of a task is one person, whatever the name reads as. */
  onePerson?: readonly string[] | undefined;
}

/** `T1=some words` as a task id and the words. The words may hold an `=` of their own. */
function byTask(given: readonly string[] | undefined): Record<string, string> {
  const said: Record<string, string> = {};
  for (const one of given ?? []) {
    const at = one.indexOf('=');
    const id = at === -1 ? '' : one.slice(0, at).trim();
    const words = at === -1 ? '' : one.slice(at + 1).trim();
    if (!/^[A-Za-z0-9._-]{1,40}$/.test(id) || words === '') {
      throw new InputError(
        '--reviewer and --no-reviewer are written as TASK=words, for example T1="Ana Lima".',
      );
    }
    said[id] = words;
  }
  return said;
}

/**
 * Creates the tasks of a plan under its slice. Running it with `apply` is the driver approving the
 * plan, so it is recorded on the slice: who, when, and exactly which plan. It sets no status and
 * assigns nobody, and a task already created for the plan is left alone.
 */
export async function planTasksCommand(
  deps: Deps,
  sliceKey: string,
  options: PlanTasksOptions,
): Promise<Lines> {
  const { plan, ignored } = await readPlan(options.file);
  const reviewers = {
    reviewers: byTask(options.reviewers),
    noReviewer: byTask(options.noReviewers),
    because: byTask(options.reviewerWhys),
    second: byTask(options.secondReviewers),
    onePerson: [...(options.onePerson ?? [])],
  };
  const slice = await sliceOrFail(deps, sliceKey);
  const notes =
    ignored.length > 0 ? [`Note: ignored fields the plan format does not have: ${ignored.join(', ')}`] : [];

  // Two findings mean the plan is not a plan for these examples at all. Everything else is advice
  // the driver may overrule; these are not.
  const blocking = checkPlanRules(slice, plan).findings.filter(
    (f) => f.code === 'wrong_slice' || f.code === 'stale_plan',
  );
  if (blocking.length > 0) {
    throw new InputError(
      `No tasks were created: ${blocking
        .map((f) => brief(f.message, 300))
        .slice(0, 3)
        .join(' ')}`,
    );
  }

  const hash = planHash(plan);
  const listed = plan.tasks.map((t) => `  ${brief(t.id, 40)} ${brief(t.title, 80)} (${brief(t.repo, 80)})`);
  if (!options.apply) {
    return {
      out: [
        `Plan ${hash.slice(0, 12)} for ${slice.key} has ${plan.tasks.length} task${plan.tasks.length === 1 ? '' : 's'}:`,
        ...listed,
        '',
        'Nothing was created. Run again with --apply to create them; doing so records that you approved this plan.',
      ],
      err: notes,
    };
  }

  writerOrFail(deps);
  const person = personAtKeyboard(deps);
  if (!person) {
    throw new ConfigError(
      'Approving a plan is a person\'s act: run this with a config whose identity is "local" and names you.',
    );
  }
  // A high-tier task with no named reviewer asks for a line saying why, before anything is
  // written: with a name or the line, the approval goes ahead.
  try {
    settleReviewers(plan, reviewers);
  } catch (error) {
    if (!(error instanceof ReviewersRefused)) throw error;
    throw new InputError(
      `No tasks were created: ${error.reason}${
        error.code === 'reviewer_reason_needed'
          ? ` Use --reviewer ${error.tasks[0] ?? 'T1'}="A name", or --no-reviewer ${error.tasks[0] ?? 'T1'}="why nobody is named".`
          : ''
      }`,
    );
  }
  // The same act as approving on the slice's page, so the page shows this plan and who approved it.
  let result: ApprovalResult;
  try {
    try {
      await keepPlan(deps, slice, plan, person);
    } catch (error) {
      // Only the page loses by this: the approval and the tasks do not depend on the plan being kept.
      if (!(error instanceof PlanRequestError) || error.code !== 'plan_too_long') throw error;
      notes.push("Note: the plan is too long to keep on the ticket, so the slice's page will not show it.");
    }
    result = await approvePlan(deps, slice, plan, person, false, undefined, reviewers);
  } catch (error) {
    if (!(error instanceof PlanRequestError)) throw error;
    if (error.code === 'slice_not_found') {
      throw new InputError(`Slice ${brief(sliceKey, 60)} could not be written to.`);
    }
    throw new InputError(
      `No tasks were created: the plan was refused because ${error.reason ?? error.code}.`,
    );
  }
  if (!result.recorded) {
    notes.push(
      result.noTasks === true
        ? 'Note: the approval could not be recorded on the slice.'
        : 'Note: the tasks were created, but the approval could not be recorded on the slice.',
    );
  }
  // A slice shown from several stories: approved, and no task created. The fixed phrase says why.
  if (result.noTasks === true) {
    return {
      out: [
        GROUPED_TASKS_REFUSED,
        ...(result.recorded
          ? [`Recorded that ${brief(person.name, 80)} approved plan ${hash.slice(0, 12)} for ${slice.key}.`]
          : []),
      ],
      err: notes,
    };
  }

  return {
    out: [
      `Created ${result.created.length} task${result.created.length === 1 ? '' : 's'} under ${slice.key}${result.created.length > 0 ? `: ${result.created.map((t) => t.key).join(', ')}` : ''}.`,
      ...(result.existing.length > 0
        ? [`Already there, left alone: ${result.existing.map((t) => t.key).join(', ')}.`]
        : []),
      `Recorded that ${brief(person.name, 80)} approved plan ${hash.slice(0, 12)}.`,
    ],
    err: notes,
  };
}

/** The start of a regular file. A pipe, a device or a directory is refused instead of being waited on. */
async function readRegularFile(path: string): Promise<string> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    // Non-blocking, so opening a pipe with no writer returns at once instead of waiting for one.
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const info = await handle.stat();
    if (!info.isFile())
      throw new InputError(`The plan file ${path} could not be read: it is not a regular file.`);
    if (info.size > MAX_PLAN_BYTES) throw new InputError(`The plan file ${path} is too large to be a plan.`);
    const buffer = Buffer.allocUnsafe(info.size);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } catch (error) {
    if (error instanceof InputError) throw error;
    const code = (error as { code?: unknown } | null)?.code;
    const why =
      code === 'ENOENT'
        ? 'there is no file there (it is looked for from the folder the command is run in)'
        : code === 'EACCES'
          ? 'it is not readable by you'
          : 'it could not be opened';
    throw new InputError(
      `The plan file ${path} could not be read: ${why}. It is your agent's reply to the context pack ` +
        '(rangefinder context <slice>), saved to a file: a plan as JSON, or a reply with the JSON in it.',
    );
  } finally {
    await handle?.close().catch(() => {});
  }
}

/**
 * Reads a plan from a file: either the JSON itself, or an agent's reply with the JSON somewhere inside.
 * Fields the format does not have are dropped and named, since agents like to add a note or an estimate;
 * anything else wrong is refused.
 */
export async function readPlan(path: string): Promise<{ plan: Plan; ignored: string[] }> {
  const read = parsePlanText(await readRegularFile(path));
  if (!read.ok) {
    throw new InputError(
      read.reason.startsWith('not valid')
        ? `The plan in ${path} is ${read.reason}`
        : `There is no plan in ${path}: ${read.reason}.`,
    );
  }
  return { plan: read.plan, ignored: read.ignored };
}

const HEADINGS = { high: 'High', medium: 'Medium', low: 'Low' } as const;

/** Every line is built from fixed words and text that has been made printable, so a plan cannot forge a line. */
export function formatReport(report: PlanCheckReport, plan: Plan): string[] {
  const lines = [`Plan check for ${brief(report.sliceKey, 60)} (plan ${report.planHash.slice(0, 12)})`, ''];
  if (report.findings.length === 0) {
    lines.push('Nothing to challenge.', '');
  } else {
    for (const severity of ['high', 'medium', 'low'] as const) {
      const group = report.findings.filter((f) => f.severity === severity);
      if (group.length === 0) continue;
      lines.push(HEADINGS[severity]);
      for (const f of group) {
        const where = f.source === 'model' && f.taskId ? ` (${brief(f.taskId, 40)})` : '';
        lines.push(`  [${f.source}] ${brief(f.message, 600)}${where}`);
      }
      lines.push('');
    }
  }
  if (report.routes.length > 0) {
    lines.push('Risk tier and who reviews what');
    const titles = new Map<string, string>();
    for (const t of plan.tasks) if (!titles.has(t.id)) titles.set(t.id, t.title);
    for (const route of report.routes) {
      lines.push(
        `  ${brief(route.taskId, 40)} ${brief(titles.get(route.taskId) ?? '', 80)}: ${brief(routeSaid(route), 400)}`,
      );
    }
    lines.push('');
  }
  const pass = report.modelPass;
  lines.push(
    pass.status === 'ran' ? 'Model pass: ran.' : `Model pass: ${pass.status}. ${brief(pass.reason, 400)}`,
  );
  lines.push('This check advises. A person approves the plan.');
  return lines;
}
