/**
 * Two tenants that sign in with the same OpenID Connect issuer and client id would let every person
 * that provider signs in into both. This is the one place that says when two sign-ins are "the same":
 * the platform file, the registry, the platform admin and a tenant's own settings all use it.
 *
 * The comparison is deliberately wide (it errs toward refusing): the issuer's scheme and host are
 * lower-cased, a default port, a query, a fragment and trailing slashes are dropped, and the rest of
 * the issuer and the client id are compared ignoring letter case. A real provider treats those as
 * different only by mistake, so a false refusal costs a different client id, never a lockout.
 */

/** The issuer as it is compared: `https://IdP.Example/Tenant/` and `https://idp.example/tenant` are one. */
export function normaliseIssuer(issuer: string): string {
  const text = issuer.trim();
  try {
    const url = new URL(text);
    // A name with a trailing dot is the same name to DNS; a letter, digit or one of "-._~" written
    // as %XX is the plain character (RFC 3986); repeated slashes are one.
    const host = url.host.replace(/\.+(?=$|:)/, '');
    const path = url.pathname
      .replace(/%(?:2d|2e|5f|7e|3[0-9]|[46][1-9a-f]|[57][0-9a])/gi, (hit) =>
        String.fromCharCode(Number.parseInt(hit.slice(1), 16)),
      )
      .replace(/\/{2,}/g, '/')
      .replace(/\/+$/, '');
    return `${url.protocol}//${host}${path}`.toLowerCase();
  } catch {
    return text.replace(/\/+$/, '').toLowerCase();
  }
}

/** A client id as it is compared: compatibility forms (full-width letters) folded, invisible characters dropped. */
const normaliseClientId = (clientId: string): string =>
  clientId
    .normalize('NFKC')
    .replace(/[\p{Cf}\p{Cc}]/gu, '')
    .trim()
    .toLowerCase();

/**
 * A key that is the same for two sign-ins that share a provider and a client, or null when the
 * identity is not OIDC (a proxy, a load balancer or the platform's own sign-in names no client).
 */
export function oidcClientKey(identity: unknown): string | null {
  if (identity === null || typeof identity !== 'object') return null;
  const one = identity as { kind?: unknown; issuer?: unknown; clientId?: unknown };
  if (one.kind !== 'oidc' || typeof one.issuer !== 'string' || typeof one.clientId !== 'string') return null;
  return `${normaliseIssuer(one.issuer)}\u0000${normaliseClientId(one.clientId)}`;
}

/** The plain words for a clash of two tenants. Names the tenants and nothing of the provider. */
export const identityClashMessage = (a: string, b: string): string =>
  `The tenants "${a}" and "${b}" would sign in with the same OpenID Connect issuer and client id, so the same people could get into both. Give each tenant a client of its own.`;

/** The first pair in a list that shares a sign-in, as the two ids, or null. */
export function firstIdentityClash(
  tenants: Iterable<{ id: string; identity: unknown }>,
): [string, string] | null {
  const seen = new Map<string, string>();
  for (const one of tenants) {
    const key = oidcClientKey(one.identity);
    if (key === null) continue;
    const earlier = seen.get(key);
    if (earlier !== undefined && earlier !== one.id) return [earlier, one.id];
    seen.set(key, one.id);
  }
  return null;
}
