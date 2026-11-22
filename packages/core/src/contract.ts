import { z } from 'zod';
import { PlanFindingSchema, PlanSchema, ReviewRouteSchema } from './plan.js';
import { FeatureSchema, SliceSchema, TaskSchema } from './slice.js';
import { UserSchema } from './user.js';

/** The HTTP contract between the server and its clients. */

export const ModulesSchema = z.object({
  plan: z.boolean(),
  review: z.boolean(),
  boardSummary: z.boolean(),
});
export type Modules = z.infer<typeof ModulesSchema>;

export const MeResponseSchema = z.object({ user: UserSchema, modules: ModulesSchema });
export type MeResponse = z.infer<typeof MeResponseSchema>;

export const SliceProgressSchema = z.object({
  total: z.number().int().nonnegative(),
  teamDone: z.number().int().nonnegative(),
});

export const SliceSummarySchema = SliceSchema.extend({
  progress: SliceProgressSchema,
  feature: FeatureSchema.nullable(),
});
export type SliceSummary = z.infer<typeof SliceSummarySchema>;

/**
 * Something about the tracker's data that hides work or makes a view incomplete.
 * Shown to people as it is: the message names what is wrong and how many items it affects.
 */
export const TrackerProblemSchema = z.object({
  /** The last is not the tracker's: it says a view could not check the work against source control. */
  code: z.enum(['unmapped_status', 'too_many_slices', 'too_many_tasks', 'evidence_unavailable']),
  message: z.string().min(1),
});
export type TrackerProblem = z.infer<typeof TrackerProblemSchema>;

export const SlicesResponseSchema = z.object({
  slices: z.array(SliceSummarySchema),
  problems: z.array(TrackerProblemSchema),
});
export type SlicesResponse = z.infer<typeof SlicesResponseSchema>;

export const SliceDetailResponseSchema = z.object({
  slice: SliceSchema,
  feature: FeatureSchema.nullable(),
  tasks: z.array(TaskSchema),
  problems: z.array(TrackerProblemSchema),
});
export type SliceDetailResponse = z.infer<typeof SliceDetailResponseSchema>;

/** A pull request as a slice's page needs it: where it is and how far along, never its text. */
export const SlicePullRequestSchema = z.object({
  repo: z.string().min(1),
  number: z.number().int().min(1),
  title: z.string(),
  state: z.enum(['open', 'closed', 'merged']),
  draft: z.boolean(),
  /** Null when source control gave no address that is safe to link to. */
  url: z.string().nullable(),
  updatedAt: z.iso.datetime(),
  /** The slice or task keys it mentions in its title, branch name or description. */
  mentions: z.array(z.string()),
});
export type SlicePullRequest = z.infer<typeof SlicePullRequestSchema>;

export const SlicePullRequestsResponseSchema = z.object({
  /** False when no source control is configured: then there is nothing to show and nothing wrong. */
  configured: z.boolean(),
  /** By repo, then by number. */
  pullRequests: z.array(SlicePullRequestSchema),
  /** What could not be searched, as plain sentences. */
  notes: z.array(z.string()),
});
export type SlicePullRequestsResponse = z.infer<typeof SlicePullRequestsResponseSchema>;

/** The teams a person can choose between, and the one shown when they have not chosen. */
export const TeamsResponseSchema = z.object({
  /** Teams that own a slice in flight, in alphabetical order. Empty when the tracker records no teams. */
  teams: z.array(z.string()),
  defaultTeam: z.string().nullable(),
});
export type TeamsResponse = z.infer<typeof TeamsResponseSchema>;

/** A slice's plan as its page needs it: the plan as stored on the ticket, checked against the slice as it is now. */
export const PlanPageResponseSchema = z.object({
  /** False when writing to the tracker is switched off: the plan can then be read but not submitted or approved here. */
  canWrite: z.boolean(),
  /** What a submit or an approval just done had to say for itself. Empty on a plain read. */
  notices: z.array(z.string()).default([]),
  /** Null when no plan has been kept on the slice. */
  plan: z
    .object({
      plan: PlanSchema,
      /** Names exactly this plan. An approval is for one hash and no other. */
      hash: z.string().regex(/^[0-9a-f]{64}$/),
      submittedBy: z.string().nullable(),
      /** What the rules say now, most serious first. The slice may have changed since the plan was written. */
      findings: z.array(PlanFindingSchema),
      routes: z.array(ReviewRouteSchema),
      approval: z
        .object({
          hash: z.string(),
          by: z.string().nullable(),
          /** False when the plan has changed since: the approval was for another version. */
          current: z.boolean(),
        })
        .nullable(),
    })
    .nullable(),
});
export type PlanPageResponse = z.infer<typeof PlanPageResponseSchema>;

/** One thing that passed through one of Rangefinder's gates for a slice: when, for whom, and what. */
export const GateEntrySchema = z.object({
  /** To the minute, in UTC: that is all the log keeps. */
  at: z.iso.datetime(),
  by: z.string(),
  what: z.string(),
});
export type GateEntry = z.infer<typeof GateEntrySchema>;

/** A slice's gate log as its page needs it, newest first. */
export const GateLogResponseSchema = z.object({ entries: z.array(GateEntrySchema) });
export type GateLogResponse = z.infer<typeof GateLogResponseSchema>;

/** `reason` is one plain sentence a page can show, for the few refusals that need explaining. */
export const ErrorResponseSchema = z.object({
  error: z.string(),
  key: z.string().optional(),
  reason: z.string().optional(),
});
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;
