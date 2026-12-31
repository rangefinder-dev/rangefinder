import { z } from 'zod';

/**
 * SCIM provisioning (docs/scim.md). Off unless the file says so; on a shared server the platform
 * admin decides, per tenant, and `enabled` is not read there (only the settings below, which an
 * admin of the tenant may change within what the platform allows).
 */

/** No server provisions more people than this, whatever any setting or limit says. */
export const MAX_SCIM_PEOPLE = 100_000;
/** The most active people where nothing says otherwise (a single server whose file and settings name no number). */
export const DEFAULT_SCIM_PEOPLE = 5000;

/** A group name as the identity provider spells it: kept exactly, compared exactly. */
const GroupNames = z.array(z.string().min(1).max(200)).max(100).default([]);

export const ScimConfigSchema = z.strictObject({
  /** Whether an identity provider may provision people and groups over SCIM. Off unless set. */
  enabled: z.boolean().default(false),
  /**
   * The most people that may be active at once; left out, 5000 on one server and the platform's
   * number on a shared one. A setting an admin may change from the app, and only ever lower on a
   * shared server.
   */
  maxPeople: z.number().int().min(1).max(MAX_SCIM_PEOPLE).optional(),
  /** SCIM groups whose people are members here. A setting. SCIM can never make anyone an admin. */
  memberGroups: GroupNames,
  /** SCIM groups whose people can only look. A setting. */
  viewerGroups: GroupNames,
});
export type ScimConfig = z.infer<typeof ScimConfigSchema>;

/** The section with its defaults filled in, whether or not the file has it. */
export const scimOf = (config: { scim?: ScimConfig | undefined }): ScimConfig =>
  ScimConfigSchema.parse(config.scim ?? {});

export type ScimRole = 'member' | 'viewer';

/**
 * The role SCIM gives a person from the groups they are in, or null for none. A group grants a role
 * only when a list names it: `scim.memberGroups` or the file's `roles.memberGroups` for member,
 * `scim.viewerGroups` or `roles.viewerGroups` for viewer. A group named nowhere grants nothing, and
 * `roles.adminGroups` is never read here: SCIM cannot make anyone an admin. Where a person's groups
 * map to both, the higher role wins (member over viewer).
 */
export function scimRoleOf(
  config: {
    scim?: ScimConfig | undefined;
    roles?: { memberGroups?: readonly string[]; viewerGroups?: readonly string[] } | undefined;
  },
  groups: readonly string[] | null,
): ScimRole | null {
  if (groups === null || groups.length === 0) return null;
  const scim = scimOf(config);
  const members = new Set([...scim.memberGroups, ...(config.roles?.memberGroups ?? [])]);
  const viewers = new Set([...scim.viewerGroups, ...(config.roles?.viewerGroups ?? [])]);
  if (groups.some((group) => members.has(group))) return 'member';
  if (groups.some((group) => viewers.has(group))) return 'viewer';
  return null;
}

/** What one group name maps to now, for the audit log: member, viewer, or none. */
export const scimGroupRoleWord = (
  config: Parameters<typeof scimRoleOf>[0],
  group: string,
): ScimRole | 'none' => scimRoleOf(config, [group]) ?? 'none';
