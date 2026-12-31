import { asciiLower, type RangefinderConfig } from './config.js';

export type Role = 'admin' | 'member' | 'viewer';

type RoleConfig = Pick<RangefinderConfig, 'identity'> & {
  admins?: readonly string[] | undefined;
  roles?: RangefinderConfig['roles'] | undefined;
};
type Person = {
  email: string;
  emailVerified?: boolean | undefined;
  groups?: readonly string[] | undefined;
  scimRole?: 'member' | 'viewer' | undefined;
};

/**
 * What this person may do here. With local identity there is one person and the machine is theirs:
 * an admin. Otherwise the first of these that fits (docs/roles.md):
 *
 * - admin: an address in `admins`, or a group in `roles.adminGroups`;
 * - viewer: an address in `roles.viewers`, or a group in `roles.viewerGroups`;
 * - member: an address in `roles.members`, or a group in `roles.memberGroups`;
 * - else the role the person's SCIM groups map to (docs/scim.md), where there is one: it takes the
 *   place of the default and never beats a list above, and is never admin;
 * - else `roles.defaultRole`, which is member where there is no `roles`.
 *
 * Addresses are compared exactly but for ASCII letter case: no trimming and no Unicode folding, so
 * an address that merely looks like someone's is somebody else's. An address earns more than the
 * default (admin, or member over a viewer default) only when the identity provider vouches for it,
 * unless the file switches that off. Being made a viewer by an address needs no such proof: it
 * takes rights away, and a person whose address is not vouched for must not come out better off.
 * A group comes from the signed sign-in, so it needs no proof either.
 */
export function roleOf(config: RoleConfig, person: Person): Role {
  if (config.identity.kind === 'local') return 'admin';
  const roles = config.roles;
  const address = typeof person.email === 'string' ? asciiLower(person.email) : '';
  const trusted = config.identity.adminsNeedVerifiedEmail === false || person.emailVerified === true;
  const groups = new Set(person.groups ?? []);
  const inGroup = (names: readonly string[] | undefined) => (names ?? []).some((name) => groups.has(name));
  const listed = (list: readonly string[] | undefined) => address !== '' && (list ?? []).includes(address);

  if ((trusted && listed(config.admins)) || inGroup(roles?.adminGroups)) return 'admin';
  if (listed(roles?.viewers) || inGroup(roles?.viewerGroups)) return 'viewer';
  if ((trusted && listed(roles?.members)) || inGroup(roles?.memberGroups)) return 'member';
  return person.scimRole ?? roles?.defaultRole ?? 'member';
}

/** Whether this person may change settings and secrets from the app. */
export function isAdmin(config: RoleConfig, user: Person): boolean {
  return roleOf(config, user) === 'admin';
}

/** The group names the config's roles mention: the only groups worth keeping from a sign-in. */
export function groupsOfInterest(config: Pick<RangefinderConfig, 'roles'>): ReadonlySet<string> {
  const roles = config.roles;
  return new Set([
    ...(roles?.adminGroups ?? []),
    ...(roles?.viewerGroups ?? []),
    ...(roles?.memberGroups ?? []),
  ]);
}
