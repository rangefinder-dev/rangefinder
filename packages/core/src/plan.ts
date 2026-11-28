import { z } from 'zod';
import { visibleOrBlank } from './visible.js';

/**
 * The plan an agent returns for a slice, before anything is built. People check and approve it;
 * tasks are created from it. Bounded in size: it is read by people and sent to a model.
 */

const short = z.string().min(1).max(300);
const prose = z.string().max(20_000);
const exampleId = z.string().min(1).max(100);

/** What a task touches. Contracts, stored data, security and money need a second reviewer. */
export const TOUCHES = ['contract', 'data', 'security', 'money', 'ui', 'config', 'infra', 'other'] as const;
export const TouchSchema = z.enum(TOUCHES);
export type Touch = z.infer<typeof TouchSchema>;

/**
 * How much human attention a task's change gets, set when the plan is made, with its reason.
 * low: the automated review, with a person sampling. medium: a person reads the important
 * information. high: a named person who knows that code, decided before the work starts.
 */
export const RISK_TIERS = ['low', 'medium', 'high'] as const;
export const RiskTierSchema = z.enum(RISK_TIERS);
export type RiskTier = z.infer<typeof RiskTierSchema>;
/** What each tier asks of people at review. */
export const REVIEW_BY_TIER = {
  low: 'automated-sampled',
  medium: 'person-reads',
  high: 'named-reviewer',
} as const satisfies Record<RiskTier, string>;

const line = z.string().max(300);
/** Whether a task changes stored data (a schema, a migration, a backfill, a deletion), and the way back. */
export const StoredDataSchema = z.strictObject({
  changes: z.boolean(),
  /** What changes, in a line. */
  what: line.optional(),
  /** How the change is rolled back, in a line. */
  rollback: line.optional(),
});
export type StoredData = z.infer<typeof StoredDataSchema>;

/** A plain identifier: it is printed in reports and matched across the plan, so no spaces or control characters. */
const taskId = z.string().regex(/^[A-Za-z0-9._-]{1,40}$/, 'must be a short identifier such as T1');

export const PlanTaskSchema = z.strictObject({
  id: taskId,
  title: short,
  repo: short,
  changes: prose,
  /** The ids of the acceptance examples this task serves. */
  examples: z.array(exampleId).max(100),
  /** Can it merge and deploy without a user seeing anything? */
  mergesDark: z.boolean(),
  /** Always stated, even when it is nothing: an omission must not quietly mean "low risk". */
  touches: z.array(TouchSchema).max(TOUCHES.length),
  /**
   * The risk tier and its one-line reason. Optional only so that a plan written before tiers
   * still reads as the plan it was, with the hash it had: nothing is ever filled in for it. Such
   * a task's tier is read from what it touches (`taskTier`) and shown as read, not stated.
   */
  risk: RiskTierSchema.optional(),
  riskReason: line.optional(),
  /** Whether it changes stored data, and how that is rolled back. */
  storedData: StoredDataSchema.optional(),
  /** The files or directories the task expects to change, as paths in its repo. */
  files: z.array(z.string().min(1).max(300)).max(50).optional(),
  /** How the task is verified, in a line or two. */
  verify: z.string().max(600).optional(),
  /** Any step somebody has to make by hand when it is deployed. */
  manualDeployStep: z.string().max(600).optional(),
});
export type PlanTask = z.infer<typeof PlanTaskSchema>;

export const PlanIntroductionSchema = z.strictObject({
  kind: z.enum(['dependency', 'screen', 'endpoint', 'pattern', 'other']),
  name: short,
  why: prose,
  examples: z.array(exampleId).max(100).default([]),
});
export type PlanIntroduction = z.infer<typeof PlanIntroductionSchema>;

export const PlanSchema = z.strictObject({
  version: z.literal(1),
  sliceKey: z.string().min(1).max(100),
  approach: prose,
  /** The examples, and their wording hashes, the plan was written against. */
  examples: z.array(z.strictObject({ id: exampleId, hash: z.string().regex(/^[0-9a-f]{12}$/) })).max(200),
  tasks: z.array(PlanTaskSchema).max(100),
  /** Contracts between tasks, agreed before the build. */
  interfaces: z
    .array(
      z.strictObject({
        name: short,
        between: z.array(taskId).max(100),
        description: prose,
      }),
    )
    .max(100)
    .default([]),
  /** What the plan reuses from the repos as they are. */
  reuses: z.array(short).max(200).default([]),
  /** Anything new: a dependency, a screen, an endpoint, a pattern. */
  introduces: z.array(PlanIntroductionSchema).max(100).default([]),
  /** The flag that keeps the slice dark until it is released. */
  flag: z.strictObject({ name: short, description: prose }).nullable(),
  /** Decisions the product owner needs to make before the build. */
  openQuestions: z.array(z.string().min(1).max(2000)).max(50).default([]),
});
export type Plan = z.infer<typeof PlanSchema>;

export const PlanFindingSchema = z.object({
  code: z.string().min(1),
  severity: z.enum(['high', 'medium', 'low']),
  message: z.string().min(1),
  taskId: z.string().optional(),
  exampleId: z.string().optional(),
});
export type PlanFinding = z.infer<typeof PlanFindingSchema>;

/** The touches that made a task high risk before plans said a tier, and that a mapped tier is read from. */
export const RISKY_TOUCHES: readonly Touch[] = ['contract', 'data', 'security', 'money'];

export const ReviewRouteSchema = z.object({
  taskId: z.string(),
  risk: RiskTierSchema,
  /** The risky things the task says it touches: a contract, stored data, security, money. */
  reasons: z.array(TouchSchema),
  /** What the tier asks of people: the automated review with a sample, a person reading, a named reviewer. */
  review: z.enum(['automated-sampled', 'person-reads', 'named-reviewer']),
  /** The plan's own reason for the tier, in a line. Null when it gives none: never made up. */
  reason: z.string().max(300).nullable().default(null),
  /** True when the plan gives no tier and it was read from what the task touches. */
  mapped: z.boolean().default(false),
});
export type ReviewRoute = z.infer<typeof ReviewRouteSchema>;

export interface TaskTier {
  tier: RiskTier;
  /** The plan's reason, on one line. Null when it gives none that can be seen. */
  reason: string | null;
  /** True when the plan gave no tier: it was read from `from`. */
  mapped: boolean;
  /** The risky things the task says it touches. */
  from: Touch[];
}

/**
 * A task's tier. Where the plan says one, that. Where it says none (a plan from before tiers),
 * by one rule: a task that says it touches a contract, stored data, security or money was high
 * before and is high; any other task had only its driver's review before and is low. The reason
 * is the plan's or nothing: none is made up for a tier that was read.
 */
export function taskTier(task: Pick<PlanTask, 'risk' | 'riskReason' | 'touches'>): TaskTier {
  const from = task.touches.filter((touch) => RISKY_TOUCHES.includes(touch));
  if (task.risk === undefined)
    return { tier: from.length > 0 ? 'high' : 'low', reason: null, mapped: true, from };
  const reason = visibleOrBlank(task.riskReason).replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ');
  return { tier: task.risk, reason: reason === '' ? null : reason, mapped: false, from };
}

const listed = (words: readonly string[]): string =>
  words.length <= 1 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;

/** A tier as a page or a ticket says it: the word alone when the plan stated it, and how it was read when not. */
export function tierSaid(tier: Pick<TaskTier, 'tier' | 'mapped' | 'from'>): string {
  if (!tier.mapped) return tier.tier;
  return tier.from.length > 0
    ? `${tier.tier} (the plan gives no tier: read from what it says it touches, ${listed(tier.from)})`
    : `${tier.tier} (the plan gives no tier: read as low because it says it touches nothing risky)`;
}

/** What each tier asks of people, as a page, a ticket and the command line say it. */
export const TIER_ASKS: Record<RiskTier, string> = {
  low: 'the automated review checks it, and a person samples',
  medium: 'a person reads the important information',
  high: 'a named person who knows that code reviews it, decided before the work starts',
};

/** One route in a line: the tier (and how it was read, when the plan did not say), what it asks, and the plan's reason. */
export function routeSaid(route: Pick<ReviewRoute, 'risk' | 'reasons' | 'reason' | 'mapped'>): string {
  const tier = tierSaid({ tier: route.risk, mapped: route.mapped, from: route.reasons });
  const said = `${tier.charAt(0).toUpperCase()}${tier.slice(1)}: ${TIER_ASKS[route.risk]}.`;
  if (route.mapped) return said;
  return route.reason === null ? `${said} No reason given.` : `${said} Reason: ${route.reason}`;
}
