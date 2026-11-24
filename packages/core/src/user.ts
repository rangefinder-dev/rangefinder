import { z } from 'zod';

/** A signed-in person. Every action is taken in someone's name. */
export const UserSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  email: z.email(),
  /**
   * True only when the identity provider said outright that the address is verified. Left out
   * otherwise: an address nobody vouched for signs a person in, and gives no rights beyond that.
   */
  emailVerified: z.boolean().optional(),
});
export type User = z.infer<typeof UserSchema>;
