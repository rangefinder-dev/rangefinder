import { z } from 'zod';

export const ExampleSchema = z.object({
  id: z.string().min(1),
  given: z.string(),
  when: z.string(),
  then: z.string(),
  hash: z.string().regex(/^[0-9a-f]{12}$/),
});
export type Example = z.infer<typeof ExampleSchema>;
