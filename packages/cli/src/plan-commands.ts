import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { ConfigError, type Deps, visibleSlice } from '@rangefinder-dev/compose';
import { brief, checkPlanRules, type Plan, PlanSchema, planHash, type User } from '@rangefinder-dev/core';
import {
  buildContextPack,
  checkPlan,
  extractJson,
  newMarker,
  type PlanCheckReport,
  readGuidance,
} from '@rangefinder-dev/plan';
import { MAX_NOTE_CHARS } from '@rangefinder-dev/ports';
import { ZodError } from 'zod';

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
const MAX_ISSUES = 10;

async function sliceOrFail(deps: Deps, key: string) {
  const slice = await visibleSlice(deps, key);
  if (!slice) throw new InputError(`Slice ${brief(key, 60)} was not found.`);
  return slice;
}

/** The pack a driver hands to their agent to get a plan back. */
export async function contextCommand(deps: Deps, sliceKey: string, guidanceDirs: string[]): Promise<Lines> {
  const slice = await sliceOrFail(deps, sliceKey);
  const [feature, guidance] = await Promise.all([
    slice.featureKey ? deps.tracker.getFeature(slice.featureKey).catch(() => null) : null,
    readGuidance(guidanceDirs),
  ]);
  return {
    out: [buildContextPack({ slice, feature, guidance: guidance.files, marker: newMarker() }).trimEnd()],
    err: guidance.problems.map((p) => `Note: ${p}`),
  };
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
const APPROVAL_MARKER = 'plan-approval';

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
function personAtKeyboard(deps: Deps): User | null {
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

  const writer = writerOrFail(deps);
  const person = personAtKeyboard(deps);
  if (!person) {
    throw new ConfigError(
      'Approving a plan is a person\'s act: run this with a config whose identity is "local" and names you.',
    );
  }
  let result: Awaited<ReturnType<typeof writer.createTasks>>;
  try {
    result = await writer.createTasks(
      slice.key,
      plan.tasks.map((t) => ({
        ref: t.id,
        title: t.title,
        description: clip(
          [
            t.changes,
            '',
            `Serves: ${t.examples.join(', ') || 'no example'}`,
            `Merges dark: ${t.mergesDark ? 'yes' : 'no'}`,
            `From plan ${hash.slice(0, 12)}, task ${t.id}.`,
          ].join('\n'),
        ),
        repo: t.repo,
      })),
      person,
    );
  } catch (error) {
    if (error instanceof ZodError) {
      const issue = error.issues[0];
      throw new InputError(
        `The plan's tasks cannot be created as they are: ${brief(issue?.path.join('.') ?? '', 80)}: ${brief(issue?.message ?? '', 200)}`,
      );
    }
    throw error;
  }
  if (!result) throw new InputError(`Slice ${brief(sliceKey, 60)} could not be written to.`);

  const approval = await writer.upsertNote(slice.key, {
    marker: APPROVAL_MARKER,
    actor: person,
    text: clip(
      [
        `Plan ${hash} approved by ${brief(person.name, 80)} on ${today(deps)}.`,
        'If the plan changes, this approval no longer covers it.',
        '',
        'Tasks:',
        ...[...result.created, ...result.existing].map((t) => `  ${t.key} (${t.ref})`),
      ].join('\n'),
    ),
  });
  if (!approval)
    notes.push('Note: the tasks were created, but the approval could not be recorded on the slice.');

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
    throw new InputError(`The plan file ${path} could not be read.`);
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
  const text = await readRegularFile(path);
  const looksLikePlan = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && 'sliceKey' in value && 'tasks' in value;
  const found = extractJson(text, looksLikePlan);
  if (!found)
    throw new InputError(
      `There is no plan in ${path}: no JSON object with "sliceKey" and "tasks" was found.`,
    );

  let parsed = PlanSchema.safeParse(found);
  const ignored: string[] = [];
  if (!parsed.success && parsed.error.issues.every((issue) => issue.code === 'unrecognized_keys')) {
    for (const issue of parsed.error.issues) {
      if (issue.code !== 'unrecognized_keys') continue;
      let target: unknown = found;
      for (const step of issue.path) target = (target as Record<PropertyKey, unknown> | undefined)?.[step];
      for (const key of issue.keys) {
        if (target && typeof target === 'object') delete (target as Record<string, unknown>)[key];
        if (ignored.length < MAX_ISSUES) ignored.push(brief([...issue.path, key].join('.'), 80));
      }
    }
    parsed = PlanSchema.safeParse(found);
  }
  if (!parsed.success) {
    const problems = parsed.error.issues
      .slice(0, MAX_ISSUES)
      .map((issue) => `${brief(issue.path.join('.') || '(plan)', 80)}: ${brief(issue.message, 160)}`);
    throw new InputError(`The plan in ${path} is not valid: ${problems.join('; ')}`);
  }
  return { plan: parsed.data, ignored };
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
    lines.push('Who reviews what');
    const titles = new Map<string, string>();
    for (const t of plan.tasks) if (!titles.has(t.id)) titles.set(t.id, t.title);
    for (const route of report.routes) {
      const who = route.review === 'driver' ? 'the driver' : `second reviewer (${route.reasons.join(', ')})`;
      lines.push(`  ${brief(route.taskId, 40)} ${brief(titles.get(route.taskId) ?? '', 80)}: ${who}`);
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
