import { z } from 'zod';
import { ExampleSchema } from './example.js';
import { StageSchema } from './stage.js';

/** Something a user can do, as named on the roadmap. The name for a family of slices. */
export const FeatureSchema = z.object({
  key: z.string().min(1),
  title: z.string(),
});
export type Feature = z.infer<typeof FeatureSchema>;

/** The most blockers one slice or task carries. A tracker may hold more; nobody reads past this many. */
export const MAX_BLOCKERS = 20;
export const MAX_BLOCKER_TITLE = 200;

/**
 * The thing in the way of a slice or a task. Only blockers that are still open are held:
 * one that has been dealt with is no longer in the way.
 */
export const BlockerSchema = z.object({
  /** The blocking ticket, or null when the tracker only says "blocked" (a flag with no ticket). */
  key: z.string().min(1).nullable(),
  /** As the tracker gave it: untrusted text. */
  title: z.string().max(MAX_BLOCKER_TITLE),
});
export type Blocker = z.infer<typeof BlockerSchema>;

/** One version of a feature that could be released on its own. The unit of intent, commitment and release. */
export const SliceSchema = z.object({
  key: z.string().min(1),
  title: z.string(),
  featureKey: z.string().min(1).nullable(),
  stage: StageSchema,
  intent: z.string(),
  examples: z.array(ExampleSchema),
  owningTeam: z.string().min(1).nullable(),
  /** When the tracker last recorded a change. Null when it does not say: an unknown time is not guessed. */
  updatedAt: z.iso.datetime().nullable(),
  /** What is in the way of the slice itself. Its tasks carry their own. */
  blockers: z.array(BlockerSchema).max(MAX_BLOCKERS).default([]),
});
export type Slice = z.infer<typeof SliceSchema>;

/** A technical piece of a slice. The unit of deployment. */
export const TaskSchema = z.object({
  key: z.string().min(1),
  sliceKey: z.string().min(1),
  title: z.string(),
  stage: StageSchema,
  repo: z.string().min(1).nullable(),
  blockers: z.array(BlockerSchema).max(MAX_BLOCKERS).default([]),
});
export type Task = z.infer<typeof TaskSchema>;
