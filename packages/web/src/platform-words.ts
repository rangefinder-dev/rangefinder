import type { PlatformAuditHealth, PlatformHealth, PlatformTenant } from '@rangefinder-dev/core/model';

/** Plain words for what the platform API says, shared by the Platform pages. */

export const STATUS_WORDS: Record<PlatformTenant['status'], string> = {
  active: 'Active',
  pending: 'Waiting for approval',
  suspended: 'Suspended',
  deleted: 'Deleted, kept until purged',
};

const IDENTITY_WORDS: Record<string, string> = {
  oidc: 'OpenID Connect',
  'trusted-proxy': 'Trusted proxy',
  'aws-alb': 'AWS load balancer',
  platform: 'The platform sign-in (made by sign-up)',
};

export const identityWords = (kind: string | null): string =>
  kind === null ? 'Cannot be read' : (IDENTITY_WORDS[kind] ?? kind);

/** One line a person can read of how a tenant is running. Nothing in it is the tenant's content. */
export function healthWords(health: PlatformHealth | undefined): string[] {
  if (!health) return ['Not known'];
  const lines = [
    health.held ? 'In memory now' : 'Not in memory now (started when it is next used)',
    health.scheduleRunning ? 'Scheduled work is running' : 'No scheduled work running',
  ];
  if (health.lastError) {
    const { stage, kind, at } = health.lastError;
    lines.push(
      `Last error: ${stage === 'build' ? 'could not be started' : 'failed while answering'} (${kind}) at ${at}`,
    );
  } else {
    lines.push('No error seen since the server started');
  }
  if (health.missingEnv.length > 0) {
    lines.push(`Not set on the platform: ${health.missingEnv.join(', ')}`);
  }
  return lines;
}

const ACTION_WORDS: Record<string, string> = {
  'tenant.created': 'Tenant created',
  'tenant.renamed': 'Tenant renamed',
  'tenant.suspended': 'Tenant suspended',
  'tenant.resumed': 'Tenant resumed',
  'tenant.deleted': 'Tenant deleted (kept)',
  'tenant.restored': 'Tenant restored',
  'tenant.purged': 'Tenant purged',
  'tenant.hosts-changed': 'Host names changed',
  'tenant.config-changed': 'Sign-in changed',
  'tenant.admins-changed': 'Tenant admins changed',
  'tenant.imported': 'Tenant imported',
  'tenant.key-rotated': 'Tenant key rotated',
  'tenant.limits-changed': 'Tenant limits changed',
  'signup.requested': 'Sign-up asked for a tenant',
  'signup.created': 'Sign-up made a tenant',
  'signup.approved': 'Sign-up approved',
  'signup.rejected': 'Sign-up rejected',
  'tenant.settings-saved': 'Tenant settings saved by its admin',
  'tenant.settings-reverted': 'Tenant settings put back by its admin',
  'signup.expired': 'Sign-up expired and removed',
  'platform.signed-in': 'Platform admin signed in',
  'platform.key-rotated': 'Platform key rotated',
  'telemetry.exporter-set': 'Tenant telemetry exporter set',
  'telemetry.exporter-changed': 'Tenant telemetry exporter changed',
  'telemetry.exporter-removed': 'Tenant telemetry exporter removed',
  'telemetry.exporter-suspended': 'Tenant telemetry exporter stopped by a platform admin',
  'telemetry.exporter-resumed': 'Tenant telemetry exporter let go again',
};
export const actionWords = (action: string): string => ACTION_WORDS[action] ?? action;

/** The kinds of act the log records, with their words, for the filter. */
export const AUDIT_ACTION_CHOICES: { value: string; words: string }[] = Object.entries(ACTION_WORDS).map(
  ([value, words]) => ({ value, words }),
);

const size = (bytes: number): string =>
  bytes < 1024
    ? `${bytes} bytes`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/** One line on how big the platform audit log is and how long it is kept. */
export function auditHealthWords(audit: PlatformAuditHealth | undefined): string {
  if (!audit) return 'The size of the audit log is not known.';
  const entries = `${audit.entries.toLocaleString('en-AU')} ${audit.entries === 1 ? 'entry' : 'entries'}`;
  const bytes = audit.bytes === null ? 'kept in memory only' : size(audit.bytes);
  const oldest = audit.oldestAt ? `oldest ${audit.oldestAt.slice(0, 10)}` : 'nothing recorded yet';
  const kept =
    audit.retentionDays === 0
      ? 'kept for ever (platform.auditRetentionDays is 0)'
      : `entries older than ${audit.retentionDays} ${audit.retentionDays === 1 ? 'day are' : 'days are'} removed`;
  return `${entries}, ${bytes}, ${oldest}; ${kept}.`;
}

/** A span in plain words: "45 minutes", "3 hours". */
export function spanWords(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 90) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  const hours = Math.round(minutes / 60);
  return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}
