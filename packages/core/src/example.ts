import { createHash } from 'node:crypto';
import { z } from 'zod';

export const ExampleSchema = z.object({
  id: z.string().min(1),
  given: z.string(),
  when: z.string(),
  then: z.string(),
  hash: z.string().regex(/^[0-9a-f]{12}$/),
});
export type Example = z.infer<typeof ExampleSchema>;

const SEPARATOR = '\u0001';

/**
 * Identifies the wording of an acceptance example. Anything recorded against an example
 * (a plan, evidence, a review) is keyed by this, so it lapses when the wording changes.
 */
export function exampleHash(given: string, when: string, then: string): string {
  return createHash('sha256').update([given, when, then].join(SEPARATOR)).digest('hex').slice(0, 12);
}

export function makeExample(id: string, given: string, when: string, then: string): Example {
  return { id, given, when, then, hash: exampleHash(given, when, then) };
}
