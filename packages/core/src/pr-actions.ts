import { z } from 'zod';

/**
 * Merging a pull request as a person (docs/pr-actions.md). What the review page is told, and what it
 * may ask. Nothing here carries a token or any word of the code host's own.
 */

/** The page's question: may I show a Merge control here, and what would it merge? */
export const MergePreviewSchema = z.object({
  /** False unless an admin turned merging on and source control is GitHub: nothing else here then means anything. */
  enabled: z.boolean(),
  /** True when this person has connected their own GitHub account. The control is shown only when so. */
  connected: z.boolean(),
  method: z.enum(['merge', 'squash', 'rebase']).default('merge'),
  pullRequest: z
    .object({
      repo: z.string(),
      number: z.number(),
      title: z.string().max(300),
      baseRef: z.string().max(200),
      headSha: z.string().regex(/^[0-9a-f]{40,64}$/),
      state: z.enum(['open', 'closed', 'merged']),
      draft: z.boolean(),
    })
    .nullable()
    .default(null),
  /** How the head commit's checks stand, as the code host lists them. `known` is false where it cannot say. */
  checks: z
    .object({
      known: z.boolean(),
      passed: z.number().int().min(0),
      failed: z.number().int().min(0),
      pending: z.number().int().min(0),
    })
    .default({ known: false, passed: 0, failed: 0, pending: 0 }),
  /** What the review and its gates say about this pull request, as plain lines: advice, never a bar. */
  gates: z.array(z.string().max(1100)).max(30).default([]),
  /** Why a merge would be refused now, in our fixed words, or null. The control is shown disabled with it. */
  cannotNow: z.string().max(300).nullable().default(null),
});
export type MergePreview = z.infer<typeof MergePreviewSchema>;

/** A merge asks for one thing: the head commit the person looked at and confirmed. */
export const MergeRequestBodySchema = z.strictObject({
  headSha: z.string().regex(/^[0-9a-f]{40,64}$/),
});
export type MergeRequestBody = z.infer<typeof MergeRequestBodySchema>;

export const MergeResponseSchema = z.object({
  merged: z.literal(true),
  /** The merge commit, where the code host says one. */
  sha: z.string().nullable(),
  message: z.string().max(400),
  /** Things to say beside it, such as a gate-log line that could not be written. */
  notices: z.array(z.string().max(600)).default([]),
});
export type MergeResponse = z.infer<typeof MergeResponseSchema>;

/** The words said when a merge is not made. Fixed: nothing the code host sent is ever repeated. */
export const MERGE_REFUSALS = {
  not_enabled: 'Merging from here is not switched on.',
  not_github: 'Merging from here works only with GitHub. Merge it on the code host.',
  not_supported: 'This source control cannot merge from here. Merge it on the code host.',
  not_connected: 'Connect your own GitHub account on the Connections page first. Nothing was merged.',
  not_open: 'This pull request is not open. Nothing was merged.',
  draft: 'This pull request is a draft. Nothing was merged.',
  head_changed:
    'The pull request changed after you looked at it. Look at it again and confirm again. Nothing was merged.',
  no_rights: 'GitHub says your account may not merge this pull request. Nothing was merged.',
  blocked:
    'GitHub says this pull request cannot be merged yet (a required check or review, or a conflict). Nothing was merged, and no rule was skipped.',
  not_ready:
    'GitHub has not yet worked out whether this can be merged. Try again in a moment. Nothing was merged.',
  host_refused: 'GitHub refused the merge. Nothing was merged.',
  in_progress: 'This pull request is being merged by another request just now.',
  too_many_requests: 'Too many attempts in a short time: wait a minute and try again.',
  github_unavailable: 'GitHub could not be reached. Nothing was merged.',
  pull_request_not_found: 'That pull request is not there, or this account cannot see it.',
} as const;
export type MergeRefusal = keyof typeof MERGE_REFUSALS;

/** The context the review's commit status is left under, and the words it says. Fixed, so a branch rule can name the context. */
export const REVIEW_STATUS_CONTEXT = 'rangefinder/review';
export const REVIEW_STATUS_WORDS = {
  success: 'Rangefinder review: nothing left to settle.',
  failure: 'Rangefinder review: findings to settle (high risk, or marked must fix).',
} as const;
