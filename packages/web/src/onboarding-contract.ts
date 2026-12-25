import { z } from 'zod';

/**
 * What the server says on the first-run checklist's route, checked on arrival like every other
 * response. Every word is shown as plain text.
 */

export const OnboardingStepSchema = z.object({
  id: z.string(),
  title: z.string(),
  state: z.enum(['done', 'todo', 'blocked', 'run']),
  optional: z.boolean(),
  why: z.string(),
  note: z.string(),
  where: z.enum(['file', 'app', 'check']),
  link: z.object({ to: z.string(), label: z.string() }),
});
export type OnboardingStep = z.infer<typeof OnboardingStepSchema>;

export const OnboardingResponseSchema = z.object({
  dismissed: z.boolean(),
  canDismiss: z.boolean(),
  steps: z.array(OnboardingStepSchema),
  done: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});
export type OnboardingResponse = z.infer<typeof OnboardingResponseSchema>;
