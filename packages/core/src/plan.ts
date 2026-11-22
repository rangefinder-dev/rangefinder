import { z } from 'zod';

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

export const ReviewRouteSchema = z.object({
  taskId: z.string(),
  risk: z.enum(['low', 'high']),
  /** Why it is high risk: the things it touches that need a second pair of eyes. */
  reasons: z.array(TouchSchema),
  review: z.enum(['driver', 'second-reviewer']),
});
export type ReviewRoute = z.infer<typeof ReviewRouteSchema>;
