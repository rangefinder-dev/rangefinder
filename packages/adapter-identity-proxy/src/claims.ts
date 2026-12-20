import { type User, UserSchema } from '@rangefinder-dev/core';
import type { JWTPayload } from 'jose';

const MAX_ID_LENGTH = 256;
/** The longest address the email standards allow. */
const MAX_EMAIL_LENGTH = 254;
const MAX_NAME_LENGTH = 200;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** Why a verified assertion still does not make a person. Fixed strings, shared by every kind of proxy. */
export type ClaimRefusal =
  | 'id claim unusable'
  | 'email claim unusable'
  | 'email not verified'
  | 'email domain not allowed';

export interface ClaimsToUser {
  claims: { id: string; email: string; name: string; groups?: string | undefined };
  /** When given, only these group names are kept: the ones the config's roles mention. */
  keepGroups?: ReadonlySet<string> | undefined;
  domains: ReadonlySet<string> | null;
  /**
   * Whether the text "true" in email_verified counts as true. Some providers send every claim as
   * text (an ALB passes on what the user-info endpoint says); a proxy that signs real JSON does not.
   */
  textTrueCounts?: boolean;
}

/** Own properties only: a claim named "constructor" must not find something on the prototype. */
export function claim(payload: JWTPayload, name: string): unknown {
  return Object.hasOwn(payload, name) ? payload[name] : undefined;
}

/** The person a verified assertion names, or the reason it names nobody. */
export function userFromClaims(payload: JWTPayload, options: ClaimsToUser): User | ClaimRefusal {
  const id = claim(payload, options.claims.id);
  if (typeof id !== 'string' || id === '' || id.length > MAX_ID_LENGTH || CONTROL.test(id)) {
    return 'id claim unusable';
  }
  const email = claim(payload, options.claims.email);
  if (typeof email !== 'string' || email === '' || email.length > MAX_EMAIL_LENGTH || CONTROL.test(email)) {
    return 'email claim unusable';
  }
  // Where the provider says outright that the address is unconfirmed, it proves nothing about who this is.
  const emailVerified = claim(payload, 'email_verified');
  if (emailVerified === false || emailVerified === 'false') return 'email not verified';
  if (options.domains) {
    const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
    if (!options.domains.has(domain)) return 'email domain not allowed';
  }
  const rawName = claim(payload, options.claims.name);
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  const usableName = name !== '' && name.length <= MAX_NAME_LENGTH && !CONTROL.test(name);
  const vouched = emailVerified === true || (options.textTrueCounts === true && emailVerified === 'true');
  const groups = groupsFrom(payload, options);
  const user = UserSchema.safeParse({
    id,
    email,
    name: usableName ? name : email,
    // Only the provider's own outright "true": absent, or anything else, vouches for nothing.
    ...(vouched ? { emailVerified: true } : {}),
    ...(groups.length > 0 ? { groups } : {}),
  });
  return user.success ? user.data : 'email claim unusable';
}

/** The groups named by the claim: text, no control characters, each once, and only those wanted. */
function groupsFrom(payload: JWTPayload, options: ClaimsToUser): string[] {
  if (options.claims.groups === undefined) return [];
  const raw = claim(payload, options.claims.groups);
  const list: unknown[] = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const kept = new Set<string>();
  for (const entry of list) {
    if (typeof entry !== 'string' || entry === '' || entry.length > 200 || CONTROL.test(entry)) continue;
    if (options.keepGroups && !options.keepGroups.has(entry)) continue;
    kept.add(entry);
    if (kept.size >= 100) break;
  }
  return [...kept];
}
