import { readFile, stat } from 'node:fs/promises';
import type { Deps } from '@rangefinder-dev/compose';
import { type Plan, PlanSchema } from '@rangefinder-dev/core';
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

async function sliceOrFail(deps: Deps, key: string) {
  const slice = await deps.tracker.getSlice(key);
  if (!slice) throw new InputError(`Slice ${key} was not found.`);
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
  const plan = await readPlan(options.file);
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
  return {
    out: options.json ? [JSON.stringify(report, null, 2)] : formatReport(report, plan),
    err: guidance.problems.map((p) => `Note: ${p}`),
  };
}

/** Reads a plan from a file: either the JSON itself, or an agent's reply with the JSON somewhere inside. */
async function readPlan(path: string): Promise<Plan> {
  let text: string;
  try {
    if ((await stat(path)).size > MAX_PLAN_BYTES)
      throw new InputError(`The plan file ${path} is too large to be a plan.`);
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError(`The plan file ${path} could not be read.`);
  }
  const looksLikePlan = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && 'sliceKey' in value && 'tasks' in value;
  const found = extractJson(text, looksLikePlan);
  if (!found)
    throw new InputError(
      `There is no plan in ${path}: no JSON object with "sliceKey" and "tasks" was found.`,
    );
  const parsed = PlanSchema.safeParse(found);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .slice(0, 10)
      .map((issue) => `${issue.path.join('.') || '(plan)'}: ${issue.message}`);
    throw new InputError(`The plan in ${path} is not valid: ${problems.join('; ')}`);
  }
  return parsed.data;
}

const HEADINGS = { high: 'High', medium: 'Medium', low: 'Low' } as const;

export function formatReport(report: PlanCheckReport, plan: Plan): string[] {
  const lines = [`Plan check for ${report.sliceKey} (plan ${report.planHash})`, ''];
  if (report.findings.length === 0) {
    lines.push('Nothing to challenge.', '');
  } else {
    for (const severity of ['high', 'medium', 'low'] as const) {
      const group = report.findings.filter((f) => f.severity === severity);
      if (group.length === 0) continue;
      lines.push(HEADINGS[severity]);
      for (const f of group)
        lines.push(`  [${f.source}] ${f.message}${f.source === 'model' && f.taskId ? ` (${f.taskId})` : ''}`);
      lines.push('');
    }
  }
  if (report.routes.length > 0) {
    lines.push('Who reviews what');
    const titles = new Map(plan.tasks.map((t) => [t.id, t.title]));
    for (const route of report.routes) {
      const who = route.review === 'driver' ? 'the driver' : `second reviewer (${route.reasons.join(', ')})`;
      lines.push(`  ${route.taskId} ${titles.get(route.taskId) ?? ''}: ${who}`);
    }
    lines.push('');
  }
  const pass = report.modelPass;
  lines.push(pass.status === 'ran' ? 'Model pass: ran.' : `Model pass: ${pass.status}. ${pass.reason}`);
  lines.push('This check advises. A person approves the plan.');
  return lines;
}
