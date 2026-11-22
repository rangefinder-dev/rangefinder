import { z } from 'zod';

/** A signed-in person. Every action is taken in someone's name. */
export const UserSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  email: z.email(),
});
export type User = z.infer<typeof UserSchema>;
