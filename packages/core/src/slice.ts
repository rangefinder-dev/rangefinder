import { z } from 'zod';
import { ExampleSchema } from './example.js';
import { StageSchema } from './stage.js';

/** Something a user can do, as named on the roadmap. The name for a family of slices. */
export const FeatureSchema = z.object({
  key: z.string().min(1),
  title: z.string(),
});
export type Feature = z.infer<typeof FeatureSchema>;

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
});
export type Slice = z.infer<typeof SliceSchema>;

/** A technical piece of a slice. The unit of deployment. */
export const TaskSchema = z.object({
  key: z.string().min(1),
  sliceKey: z.string().min(1),
  title: z.string(),
  stage: StageSchema,
  repo: z.string().min(1).nullable(),
});
export type Task = z.infer<typeof TaskSchema>;
