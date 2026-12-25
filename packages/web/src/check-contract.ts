import { SymptomsSchema } from '@rangefinder-dev/core/model';
import { z } from 'zod';

/**
 * What the server says on the Setup check page's routes, checked on arrival like every other
 * response. A section's words come from adapters and from the config: this page shows them as
 * plain text and nothing else.
 */

export const CheckProblemSchema = z.object({ message: z.string(), fix: z.string() });

export const CheckSectionSchema = z.object({
  name: z.string(),
  title: z.string(),
  status: z.enum(['ok', 'problem', 'not configured']),
  lines: z.array(z.string()),
  problems: z.array(CheckProblemSchema),
});
export type CheckSection = z.infer<typeof CheckSectionSchema>;

export const CheckSectionsResponseSchema = z.object({
  sections: z.array(z.object({ name: z.string(), title: z.string() })),
});

export const CheckSectionResponseSchema = z.object({ section: CheckSectionSchema });

export const CheckSymptomsResponseSchema = z.object({
  symptoms: SymptomsSchema.nullable(),
  warnings: z.array(z.string()),
});
export type CheckSymptomsResponse = z.infer<typeof CheckSymptomsResponseSchema>;
