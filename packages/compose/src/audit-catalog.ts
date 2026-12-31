import { AUDIT_CATALOG, type AuditActionEntry } from '@rangefinder-dev/store';
import { PLATFORM_AUDIT_ACTIONS, type PlatformAuditAction } from './platform-audit.js';

const PLATFORM_SUMMARIES: Readonly<Record<PlatformAuditAction, string>> = {
  'tenant.created': 'A platform admin made a tenant.',
  'tenant.renamed': 'A platform admin renamed a tenant.',
  'tenant.suspended': 'A platform admin suspended a tenant.',
  'tenant.resumed': 'A platform admin let a suspended tenant go on.',
  'tenant.deleted': 'A platform admin deleted a tenant (it can be brought back).',
  'tenant.restored': 'A platform admin brought a deleted tenant back.',
  'tenant.purged': 'A platform admin removed a deleted tenant for good.',
  'tenant.hosts-changed': "A platform admin changed a tenant's host names.",
  'tenant.config-changed': "A platform admin changed a tenant's config.",
  'tenant.admins-changed': "A platform admin changed a tenant's admins.",
  'tenant.imported': 'A platform admin imported a tenant.',
  'tenant.key-rotated': "A tenant's own data key was changed.",
  'tenant.limits-changed': "A platform admin changed a tenant's limits.",
  'signup.requested': 'Someone asked for a tenant at the sign-up page.',
  'signup.created': 'A sign-up made a tenant.',
  'signup.approved': 'A platform admin approved a sign-up.',
  'signup.rejected': 'A platform admin rejected a sign-up.',
  'signup.expired': 'A sign-up waited too long and was removed.',
  'tenant.settings-saved': "A tenant's admin saved its settings (the parts, never a value).",
  'tenant.settings-reverted': "A tenant's admin went back to earlier settings.",
  'platform.signed-in': 'A platform admin signed in.',
  'platform.key-rotated': "The platform key was changed and every tenant's data key sealed again.",
  'telemetry.exporter-set': "A tenant's own telemetry destination was set.",
  'telemetry.exporter-changed': "A tenant's own telemetry destination was changed.",
  'telemetry.exporter-removed': "A tenant's own telemetry destination was removed.",
  'telemetry.exporter-suspended': "A platform admin stopped a tenant's telemetry destination.",
  'telemetry.exporter-resumed': "A platform admin let a tenant's telemetry destination send again.",
};

export interface AuditCatalogEntry extends Omit<AuditActionEntry, 'detail'> {
  /** Where the row is kept: `tenant` in the tenant's own audit log, `platform` in the platform's. */
  scope: 'tenant' | 'platform';
  detail: Readonly<Record<string, string>>;
}

/**
 * Every action there is, in the tenant's audit log and the platform's. Tenant lifecycle and telemetry
 * exporter acts are the platform's: a platform admin does them, to a tenant that may be suspended, and
 * they are in the platform audit log with the tenant's id (docs/audit-log.md says where each is read).
 */
export function auditCatalog(): AuditCatalogEntry[] {
  return [
    ...AUDIT_CATALOG.map((entry): AuditCatalogEntry => ({ ...entry, scope: 'tenant' })),
    ...PLATFORM_AUDIT_ACTIONS.map(
      (action): AuditCatalogEntry => ({
        action,
        group: 'platform',
        summary: PLATFORM_SUMMARIES[action],
        who: 'admin',
        target: 'the tenant, by its id',
        detail: {},
        scope: 'platform',
      }),
    ),
  ];
}
