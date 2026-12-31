import { probeOidcProvider } from '@rangefinder-dev/adapter-identity-proxy';
import type { Probeable } from '@rangefinder-dev/ports';
import type { RangefinderConfig } from './config.js';

/**
 * A read-only look at the OpenID Connect provider the config names, for the Setup check. Null for
 * any other kind of identity: only an oidc one has a provider of its own to ask. It needs no
 * secret and signs nobody in; with controls on outgoing calls it asks through the tenant's own.
 */
export function identityProbe(
  config: RangefinderConfig,
  options: { fetch?: typeof fetch } = {},
): Probeable | null {
  const identity = config.identity;
  if (identity.kind !== 'oidc') return null;
  return {
    probe: () => probeOidcProvider({ issuer: identity.issuer, timeoutMs: identity.timeoutMs }, options.fetch),
  };
}
