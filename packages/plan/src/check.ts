import {
  checkPlanRules,
  type Plan,
  type PlanFinding,
  planHash,
  type ReviewRoute,
  type Slice,
} from '@rangefinder-dev/core';
import { type AgentRuntime, PortUnavailableError } from '@rangefinder-dev/ports';
import { sliceText } from './context.js';
import { FENCE_RULE, fence, newMarker } from './fence.js';
import type { GuidanceFile } from './guidance.js';

export type ReportFinding = PlanFinding & { source: 'rule' | 'model' };

export type ModelPass = { status: 'ran' } | { status: 'skipped' | 'failed'; reason: string };

export interface PlanCheckReport {
  sliceKey: string;
  /** Identifies exactly the plan that was checked. */
  planHash: string;
  findings: ReportFinding[];
  routes: ReviewRoute[];
  modelPass: ModelPass;
}

export interface PlanCheckInput {
  slice: Slice;
  plan: Plan;
  guidance: readonly GuidanceFile[];
  /** Null when no agent is configured: the rules still run. */
  agent: AgentRuntime | null;
}

/** What the model may say. Anything else it says is dropped. */
const MODEL_CODES = ['not_simplest', 'reuse_available', 'unrequested', 'risk_missed', 'other'] as const;
const MAX_MODEL_FINDINGS = 20;
const MAX_MESSAGE = 500;

/**
 * Checks a plan against its slice. The rules always run. The model pass adds advice when an agent is
 * available; if it is not, or it answers badly, the report says so and the rules stand on their own.
 * The check advises. It never approves, blocks or changes anything.
 */
export async function checkPlan({ slice, plan, guidance, agent }: PlanCheckInput): Promise<PlanCheckReport> {
  const rules = checkPlanRules(slice, plan);
  const findings: ReportFinding[] = rules.findings.map((f) => ({ ...f, source: 'rule' }));
  const base = { sliceKey: slice.key, planHash: planHash(plan), routes: rules.routes };

  if (plan.sliceKey !== slice.key) {
    return { ...base, findings, modelPass: { status: 'skipped', reason: 'The plan is not for this slice.' } };
  }
  if (!agent)
    return { ...base, findings, modelPass: { status: 'skipped', reason: 'No agent is configured.' } };

  let text: string;
  try {
    text = (await agent.run({ prompt: buildPrompt(slice, plan, guidance) })).text;
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    const why = error.cause instanceof Error ? error.cause.message : 'no reason given';
    return {
      ...base,
      findings,
      modelPass: { status: 'failed', reason: `The agent could not be run: ${why}` },
    };
  }

  const answer = extractJson(text, isAnswer);
  if (!answer) {
    return {
      ...base,
      findings,
      modelPass: {
        status: 'failed',
        reason: 'The agent answered with nothing that could be read as findings.',
      },
    };
  }
  return {
    ...base,
    findings: [...findings, ...modelFindings(answer.findings, plan)],
    modelPass: { status: 'ran' },
  };
}

const isAnswer = (value: unknown): value is { findings: unknown[] } =>
  typeof value === 'object' && value !== null && Array.isArray((value as { findings?: unknown }).findings);

/** Keeps only what the model is allowed to say, in the shape and size we allow. */
function modelFindings(raw: unknown[], plan: Plan): ReportFinding[] {
  const taskIds = new Set(plan.tasks.map((t) => t.id));
  const kept: ReportFinding[] = [];
  for (const item of raw) {
    if (kept.length === MAX_MODEL_FINDINGS) break;
    if (typeof item !== 'object' || item === null) continue;
    const { code, message, taskId } = item as { code?: unknown; message?: unknown; taskId?: unknown };
    if (typeof code !== 'string' || !(MODEL_CODES as readonly string[]).includes(code)) continue;
    if (typeof message !== 'string' || message.trim() === '') continue;
    kept.push({
      code,
      // Advice, always: the model cannot raise or lower how much weight its own words carry.
      severity: 'medium',
      source: 'model',
      message: message.replace(/\s+/g, ' ').trim().slice(0, MAX_MESSAGE),
      ...(typeof taskId === 'string' && taskIds.has(taskId) ? { taskId } : {}),
    });
  }
  return kept;
}

function buildPrompt(slice: Slice, plan: Plan, guidance: readonly GuidanceFile[]): string {
  const marker = newMarker();
  const guidanceText = guidance.length
    ? guidance.map((g) => `--- ${g.repo}/${g.name} ---\n${g.text}`).join('\n\n')
    : '(no guidance files were supplied)';
  return [
    'You are reviewing a plan for a slice of software before anything is built. Do not change any file.',
    FENCE_RULE,
    'Judge only these things, against the slice and the guidance:',
    '- not_simplest: is there a plainly simpler approach that satisfies the same examples?',
    '- reuse_available: does the plan write something the guidance says already exists, or add a dependency where one is already used?',
    '- unrequested: does any task or addition go beyond what the examples ask for?',
    '- risk_missed: does a task touch a public contract, stored data, security or money without saying so in "touches"?',
    '- other: anything else a careful engineer would challenge before building.',
    'Say nothing about things that are fine. If there is nothing to challenge, return no findings.',
    'Reply with one JSON object and nothing else:',
    '{"findings":[{"code":"not_simplest|reuse_available|unrequested|risk_missed|other","message":"one or two sentences","taskId":"optional task id"}]}',
    '## The slice',
    fence('slice', `${slice.key}: ${slice.title}\n\n${sliceText(slice)}`, marker),
    '## Standing guidance',
    fence('guidance', guidanceText, marker),
    '## The plan',
    fence('plan', JSON.stringify(plan, null, 2), marker),
  ].join('\n\n');
}

const MAX_TEXT = 2_000_000;
const MAX_STARTS = 200;
const MAX_DEPTH = 5;

/**
 * Finds the first JSON value in an agent's output that `accept` approves of. Agents wrap answers in
 * prose, code fences and their own envelopes; this looks through all three without knowing the harness.
 */
export function extractJson<T>(text: string, accept: (value: unknown) => value is T, depth = 0): T | null {
  if (depth > MAX_DEPTH || text.length > MAX_TEXT) return null;
  const tryValue = (value: unknown): T | null => {
    if (accept(value)) return value;
    // An envelope: the answer may be inside one of its strings.
    for (const inner of strings(value)) {
      const found = extractJson(inner, accept, depth + 1);
      if (found) return found;
    }
    return null;
  };

  const whole = parse(text.trim());
  if (whole !== undefined) {
    const found = tryValue(whole);
    if (found) return found;
  }
  let starts = 0;
  for (
    let i = text.indexOf('{');
    i !== -1 && starts < MAX_STARTS;
    i = text.indexOf('{', i + 1), starts += 1
  ) {
    const end = matchingBrace(text, i);
    if (end === -1) continue;
    const value = parse(text.slice(i, end + 1));
    if (value === undefined) continue;
    const found = tryValue(value);
    if (found) return found;
    i = end;
  }
  return null;
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The index of the brace closing the one at `start`, respecting strings, or -1. */
function matchingBrace(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Every string inside a parsed value, a few levels deep. */
function* strings(value: unknown, depth = 0): Generator<string> {
  if (depth > MAX_DEPTH) return;
  if (typeof value === 'string') {
    if (value.includes('{')) yield value;
  } else if (Array.isArray(value)) {
    for (const item of value.slice(0, 100)) yield* strings(item, depth + 1);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value).slice(0, 100)) yield* strings(item, depth + 1);
  }
}
