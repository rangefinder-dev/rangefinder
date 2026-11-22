import { z } from 'zod';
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

export const SlicesResponseSchema = z.object({ slices: z.array(SliceSummarySchema) });
export type SlicesResponse = z.infer<typeof SlicesResponseSchema>;

export const SliceDetailResponseSchema = z.object({
  slice: SliceSchema,
  feature: FeatureSchema.nullable(),
  tasks: z.array(TaskSchema),
});
export type SliceDetailResponse = z.infer<typeof SliceDetailResponseSchema>;

export const ErrorResponseSchema = z.object({ error: z.string(), key: z.string().optional() });
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;
