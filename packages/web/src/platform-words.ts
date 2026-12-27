import type { PlatformHealth, PlatformTenant } from '@rangefinder-dev/core/model';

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
  'signup.requested': 'Sign-up asked for a tenant',
  'signup.created': 'Sign-up made a tenant',
  'signup.approved': 'Sign-up approved',
  'signup.rejected': 'Sign-up rejected',
  'signup.expired': 'Sign-up expired and removed',
  'platform.signed-in': 'Platform admin signed in',
  'platform.key-rotated': 'Platform key rotated',
};
export const actionWords = (action: string): string => ACTION_WORDS[action] ?? action;
