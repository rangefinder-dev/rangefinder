/**
 * Plain words for the ways a real service can answer badly, shared by every adapter that speaks
 * HTTP. Nothing here quotes a body, a header value, an address or a token: only what kind of
 * answer it was, so the words are safe to show and to put in a diagnostic bundle.
 *
 * The shapes this describes (an HTML sign-in page, a Retry-After date, the SSO header GitHub sets)
 * are written from memory of how these services behave and are unverified against real ones.
 */

/** A reason to come back later from Retry-After, which is a number of seconds or an HTTP date. Null when absent or unusable. */
export function retryAfterWords(value: string | null, now: () => number = Date.now): string | null {
  const text = (value ?? '').trim();
  if (/^\d{1,6}$/.test(text)) return `retry in ${Number(text)} seconds`;
  if (text === '' || text.length > 64) return null;
  const at = Date.parse(text);
  if (!Number.isFinite(at)) return null;
  const seconds = Math.max(0, Math.ceil((at - now()) / 1000));
  return `retry in ${seconds} seconds`;
}

const isHtml = (type: string | null): boolean => /\b(text\/html|application\/xhtml)/i.test(type ?? '');

/**
 * A short, plain note to put after "answered <status>", saying what kind of failure it was where
 * the number alone does not. Empty where there is nothing more to say.
 */
export function statusNote(response: { status: number; headers: Headers }): string {
  const { status, headers } = response;
  // GitHub sets this when an organisation's single sign-on has not been granted to the token.
  if (headers.get('x-github-sso')) {
    return ', the organisation requires single sign-on, and this token has not been authorised for it';
  }
  // Jira asks for a CAPTCHA after several wrong sign-ins, and then refuses the token until one is solved.
  if (/CAPTCHA/i.test(headers.get('x-authentication-denied-reason') ?? '')) {
    return ', the service wants a CAPTCHA solved after repeated failed sign-ins';
  }
  if ((status === 401 || status === 403 || status === 200) && isHtml(headers.get('content-type'))) {
    return ', a web page, not data: a sign-in or single sign-on page, or a proxy, is in front of the service';
  }
  if (status === 429) return '';
  // GitHub names the permission a refused request needed, in this header, as "pull_requests=write".
  const needs = headers.get('x-accepted-github-permissions') ?? '';
  if ((status === 403 || status === 404) && /^[\w=,;: -]{1,120}$/.test(needs)) {
    return `, the token or app needs: ${needs.replace(/\s+/g, ' ')}`;
  }
  if (status >= 500) return ', a fault at the service, not a setting here';
  return '';
}

/** What a body that could not be read as JSON was, as far as its first bytes say. Never the bytes themselves. */
export function describeBadBody(
  bytes: Uint8Array,
  contentType: string | null,
): 'empty' | 'html' | 'cut off' | 'not JSON' {
  const text = Buffer.from(bytes.subarray(0, 2_000)).toString('utf8').trimStart();
  if (bytes.byteLength === 0 || text === '') return 'empty';
  if (isHtml(contentType) || /^<(!doctype|html|\?xml|head|body)/i.test(text)) return 'html';
  // It begins like JSON but does not end: a connection that dropped, or a proxy that cut it short.
  if (/^[[{]/.test(text)) return 'cut off';
  return 'not JSON';
}

/** The cause to give for a body that was not JSON. Keeps "something that is not JSON" for the plain case. */
export function badBodyCause(system: string, bytes: Uint8Array, contentType: string | null): string {
  switch (describeBadBody(bytes, contentType)) {
    case 'empty':
      return `${system} answered with an empty body where data was expected`;
    case 'html':
      return `${system} answered with a web page instead of data (a sign-in or single sign-on page, or a proxy, is probably in front of it)`;
    case 'cut off':
      return `${system} answered with JSON that was cut off part way (the connection may have dropped)`;
    default:
      return `${system} answered with something that is not JSON`;
  }
}

/** The minimum of a zod-style issue that is needed to say which field was wrong. */
export interface ShapeIssue {
  path: readonly PropertyKey[];
  code?: string;
  expected?: unknown;
}

/** Where in the answer the problem was: "issues[0].fields.status". Only keys and positions; never a value. */
export function pathWords(path: readonly PropertyKey[]): string {
  let out = '';
  for (const key of path.slice(0, 8)) {
    if (typeof key === 'number') out += `[${key}]`;
    else {
      const name = String(key)
        .replace(/[^\w$-]/g, '?')
        .slice(0, 40);
      out += out === '' ? name : `.${name}`;
    }
  }
  return out === '' ? 'the answer itself' : out;
}

/**
 * The cause for an answer that parsed as JSON but not in the shape wanted: which field it was,
 * and whether it was missing or of another type. Quotes no value from the answer.
 */
export function shapeCause(system: string, issues: readonly ShapeIssue[]): string {
  const first = issues[0];
  const where = first ? pathWords(first.path) : 'the answer itself';
  const what =
    first?.code === 'invalid_type' && typeof first.expected === 'string'
      ? `expected ${first.expected.slice(0, 20)} (missing, or another type)`
      : 'not in the form this adapter reads';
  const more = issues.length > 1 ? `; ${issues.length - 1} more fields were also unexpected` : '';
  return `${system} answered in a shape this adapter does not understand: ${where} was ${what}${more}`;
}
