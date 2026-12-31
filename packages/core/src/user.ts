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
  /**
   * The groups the identity provider put the person in, when the config names a claim for them
   * (`identity.claims.groups`). Only the groups that `roles` mentions are kept, so a long list at
   * the provider costs nothing here.
   */
  groups: z.array(z.string().min(1).max(200)).max(100).optional(),
  /**
   * The role the person's SCIM groups map to (docs/scim.md), set by the server on each request from
   * what the identity provider provisioned and never read from a sign-in. It is only ever member or
   * viewer: SCIM cannot make anyone an admin, and it only replaces the default role.
   */
  scimRole: z.enum(['member', 'viewer']).optional(),
});
export type User = z.infer<typeof UserSchema>;
