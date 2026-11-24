import { asciiLower, type RangefinderConfig } from './config.js';

/**
 * Whether this person may change settings and secrets from the app.
 *
 * With local identity there is one person and the machine is theirs, so they may. Otherwise only
 * an address in `admins`, compared exactly but for ASCII letter case: no trimming and no Unicode
 * folding, so an address that merely looks like an admin's is somebody else's. And, unless the
 * file switches it off, only when the identity provider said the address is verified.
 */
export function isAdmin(
  config: Pick<RangefinderConfig, 'identity'> & { admins?: readonly string[] | undefined },
  user: { email: string; emailVerified?: boolean | undefined },
): boolean {
  if (config.identity.kind === 'local') return true;
  if (typeof user.email !== 'string' || user.email === '') return false;
  // An admin is picked out by address, so the address must be one the provider vouches for. Only
  // the file can say otherwise (identity.adminsNeedVerifiedEmail), for a provider that never says.
  if (config.identity.adminsNeedVerifiedEmail !== false && user.emailVerified !== true) return false;
  return (config.admins ?? []).includes(asciiLower(user.email));
}
