import { brief, type Plan, PlanSchema } from '@rangefinder-dev/core';
import { extractJson } from './check.js';

const MAX_ISSUES = 8;

export type PlanText = { ok: true; plan: Plan; ignored: string[] } | { ok: false; reason: string };

/**
 * Finds the plan in what an agent replied: bare JSON, a fenced block, or JSON in the middle of prose.
 * Fields the format does not have are dropped and named. The reason for a refusal is one bounded line.
 */
export function parsePlanText(text: string): PlanText {
  const looksLikePlan = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && 'sliceKey' in value && 'tasks' in value;
  const found = extractJson(text, looksLikePlan);
  if (!found) return { ok: false, reason: 'no JSON object with "sliceKey" and "tasks" was found' };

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
    return { ok: false, reason: `not valid: ${problems.join('; ')}` };
  }
  return { ok: true, plan: parsed.data, ignored };
}
