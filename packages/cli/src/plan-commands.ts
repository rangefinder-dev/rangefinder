import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import type { Deps } from '@rangefinder-dev/compose';
import { brief, type Plan, PlanSchema } from '@rangefinder-dev/core';
import {
  buildContextPack,
  checkPlan,
  extractJson,
  newMarker,
  type PlanCheckReport,
  readGuidance,
} from '@rangefinder-dev/plan';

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
  const slice = await deps.tracker.getSlice(key);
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
  return { out: options.json ? [JSON.stringify(report, null, 2)] : formatReport(report, plan), err: notes };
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
