import type { SessionPolicy } from '@rangefinder-dev/ports';
import type { RangefinderConfig } from './config.js';

/** What a session lasts when the identity kind has no say: only used where nothing keeps sessions. */
const DEFAULT_POLICY: SessionPolicy = { hours: 8, idleMinutes: 120 };

/**
 * The longest a platform lets any tenant's session last, and the longest it may sit unused. Set
 * once in the platform file (`limits.sessions`), and held over whatever a tenant's own settings say.
 */
export interface SessionMaximums {
  hours: number;
  /** 0 means the platform sets no idle limit of its own. */
  idleMinutes: number;
}

/**
 * How long a session lasts and how long it may sit idle, from the config in use (the file's value,
 * or a shorter one an admin chose in the app), then held to the platform's maximums where there are
 * any. Read afresh for each request, so a change applies to sessions already begun.
 */
export function sessionPolicyOf(
  identity: RangefinderConfig['identity'],
  maximums?: SessionMaximums,
): SessionPolicy {
  const base =
    identity.kind === 'oidc' || identity.kind === 'platform'
      ? { hours: identity.sessionHours, idleMinutes: identity.idleMinutes }
      : DEFAULT_POLICY;
  if (!maximums) return base;
  return {
    hours: Math.min(base.hours, maximums.hours),
    idleMinutes:
      maximums.idleMinutes > 0
        ? base.idleMinutes === 0
          ? maximums.idleMinutes
          : Math.min(base.idleMinutes, maximums.idleMinutes)
        : base.idleMinutes,
  };
}
