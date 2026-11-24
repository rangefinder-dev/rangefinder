import type { PersonCredential } from '@rangefinder-dev/ports';

/**
 * A person's own Atlassian API token, as Jira Cloud takes one: Basic authentication with the
 * account's email address. The pair is held only inside the function it returns.
 *
 * An OAuth (3LO) grant would be another PersonCredential, giving "Bearer <access token>" and
 * refreshing it when it has run out: see docs/moves-oauth.md. Nothing that moves an issue would change.
 */
export function apiTokenCredential(email: string, token: string): PersonCredential {
  const header = `Basic ${Buffer.from(`${email}:${token}`, 'utf8').toString('base64')}`;
  return { authorization: async () => header };
}

/** What a pasted API token may look like: one line of printable ASCII, of a believable length. */
export const API_TOKEN = /^[\x21-\x7e]{8,2000}$/;
