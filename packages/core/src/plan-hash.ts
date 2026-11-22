import { createHash } from 'node:crypto';
import type { Plan } from './plan.js';

/** Sorted keys at every level, so the same plan always serialises the same way. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, inner]) => [key, canonical(inner)]),
    );
  }
  return value;
}

/** Identifies exactly this plan. An approval is recorded against it and lapses if the plan changes. */
/** The whole digest: an approval rests on it, and the plan's author is the one who might want a collision. */
export function planHash(plan: Plan): string {
  return createHash('sha256')
    .update(JSON.stringify(canonical(plan)))
    .digest('hex');
}
