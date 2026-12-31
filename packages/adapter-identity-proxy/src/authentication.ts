import type { JWTPayload } from 'jose';
import { claim } from './claims.js';

/**
 * What an OpenID Connect provider says about how a person proved who they are: `amr` (the
 * methods, RFC 8176) and `acr` (the assurance level, a value the provider defines), and `auth_time`
 * (when they last did). These are the provider's own words. Rangefinder believes them as much as
 * it believes the rest of the ID token (it is signed), and no more: whether a provider puts the
 * truth in them is its own matter, and this has not been checked against any real provider.
 */

export interface MfaRule {
  /** Refuse a sign-in the provider does not say used a second factor. */
  require: boolean;
  /** Any one of these in `amr` counts as a second factor. */
  amrValues: readonly string[];
  /** One of these as `acr` counts as a second factor. */
  acrValues: readonly string[];
}

export type MfaVerdict =
  /** The provider said a second factor was used. */
  | 'asserted'
  /** The provider sent neither an `amr` nor an `acr` claim. */
  | 'silent'
  /** The provider sent one or both, and neither names an accepted value. */
  | 'not-accepted';

const MAX_VALUES = 30;
const MAX_VALUE_CHARS = 200;

function strings(value: unknown): string[] {
  const list: unknown[] = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  return list
    .filter((one): one is string => typeof one === 'string' && one.length <= MAX_VALUE_CHARS)
    .slice(0, MAX_VALUES);
}

/** What the token says about the second factor, whether or not it is required. */
export function mfaVerdict(payload: JWTPayload, rule: Pick<MfaRule, 'amrValues' | 'acrValues'>): MfaVerdict {
  const amr = strings(claim(payload, 'amr'));
  const acrRaw = claim(payload, 'acr');
  const acr = typeof acrRaw === 'string' && acrRaw.length <= MAX_VALUE_CHARS ? acrRaw : null;
  if (amr.length === 0 && acr === null) return 'silent';
  if (amr.some((one) => rule.amrValues.includes(one))) return 'asserted';
  if (acr !== null && rule.acrValues.includes(acr)) return 'asserted';
  return 'not-accepted';
}

/** When the person last proved who they are at the provider, as an ISO time, or null when the token does not say. */
export function authTimeOf(payload: JWTPayload): string | null {
  const seconds = claim(payload, 'auth_time');
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null;
  const at = new Date(seconds * 1000);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}
