import { asciiLower, type RangefinderConfig } from './config.js';

/**
 * Whether this person may change settings and secrets from the app.
 *
 * With local identity there is one person and the machine is theirs, so they may. Otherwise only
 * an address in `admins`, compared exactly but for ASCII letter case: no trimming and no Unicode
 * folding, so an address that merely looks like an admin's is somebody else's.
 */
export function isAdmin(
  config: Pick<RangefinderConfig, 'identity'> & { admins?: readonly string[] | undefined },
  user: { email: string },
): boolean {
  if (config.identity.kind === 'local') return true;
  if (typeof user.email !== 'string' || user.email === '') return false;
  return (config.admins ?? []).includes(asciiLower(user.email));
}
