/**
 * The one way this script talks to Jira. It sends only the requests on ALLOWED, only to the host
 * given as --site, never follows a redirect (the credentials would go with it), and says nothing
 * of a failure but a status or a fixed phrase: what Jira wrote, and what the network library wrote,
 * can carry anything.
 */

export interface Reply {
  status: number;
  ok: boolean;
  /** The JSON body, or undefined when there was none or it could not be read. */
  body: unknown;
}

/** A request that failed before an answer came: the message is fixed and carries no detail of the request. */
export class Unreachable extends Error {}

/** A request this script does not make. A mistake in the script, never a condition of the site. */
export class NotAllowed extends Error {}

const SEG = '[A-Za-z0-9_-]+';
const KEY = '[A-Za-z][A-Za-z0-9_]*';
const QUERY = '(\\?[A-Za-z0-9_=&,.%+-]*)?';

/**
 * Everything this script may ask of Jira. There is no PUT and no DELETE, and nothing that changes a
 * workflow, a permission, a scheme, a screen or a board.
 */
const ALLOWED: Array<[method: 'GET' | 'POST', path: RegExp]> = [
  ['GET', /^\/rest\/api\/3\/myself$/],
  ['GET', new RegExp(`^/rest/api/3/project/${KEY}${QUERY}$`)],
  ['GET', new RegExp(`^/rest/api/3/project/${KEY}/statuses$`)],
  ['GET', new RegExp(`^/rest/api/3/project/${KEY}/version${QUERY}$`)],
  ['GET', /^\/rest\/api\/3\/issuetype$/],
  ['GET', new RegExp(`^/rest/api/3/issuetype/project${QUERY}$`)],
  ['POST', /^\/rest\/api\/3\/issuetype$/],
  ['GET', /^\/rest\/api\/3\/field$/],
  ['POST', /^\/rest\/api\/3\/field$/],
  ['GET', new RegExp(`^/rest/api/3/field/${SEG}/context${QUERY}$`)],
  ['GET', new RegExp(`^/rest/api/3/field/${SEG}/context/${SEG}/option${QUERY}$`)],
  ['POST', new RegExp(`^/rest/api/3/field/${SEG}/context/${SEG}/option$`)],
  ['GET', /^\/rest\/api\/3\/issueLinkType$/],
  ['POST', /^\/rest\/api\/3\/issueLinkType$/],
  ['POST', /^\/rest\/api\/3\/version$/],
  // A search is a POST that only reads.
  ['POST', /^\/rest\/api\/3\/search\/jql$/],
  ['POST', /^\/rest\/api\/3\/issue$/],
  ['GET', new RegExp(`^/rest/api/3/issue/${KEY}-\\d+${QUERY}$`)],
];

/** Paths a dry run may POST to: a search reads and changes nothing. */
const READING_POSTS = new Set(['/rest/api/3/search/jql']);

export const MAX_BODY_BYTES = 8_000_000;
/** The longest wait for a Retry-After. */
const MAX_WAIT_SECONDS = 60;

export interface ClientOptions {
  site: string;
  email: string;
  token: string;
  fetch: typeof fetch;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** A dry run: any request that is not a read is refused here, whatever the script asks. */
  readOnly?: boolean;
}

export class Client {
  readonly #site: string;
  readonly #authorization: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #readOnly: boolean;

  constructor(options: ClientOptions) {
    this.#site = options.site;
    this.#authorization = `Basic ${Buffer.from(`${options.email}:${options.token}`).toString('base64')}`;
    this.#fetch = options.fetch;
    this.#timeoutMs = options.timeoutMs ?? 20_000;
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#readOnly = options.readOnly === true;
  }

  get(path: string): Promise<Reply> {
    return this.#send('GET', path, undefined);
  }

  post(path: string, body: unknown): Promise<Reply> {
    return this.#send('POST', path, body);
  }

  async #send(method: 'GET' | 'POST', path: string, body: unknown): Promise<Reply> {
    const pathname = path.split('?')[0] as string;
    if (!ALLOWED.some(([m, p]) => m === method && p.test(path))) {
      throw new NotAllowed(`this script does not make the request ${method} ${pathname}`);
    }
    if (this.#readOnly && method !== 'GET' && !READING_POSTS.has(pathname)) {
      throw new NotAllowed(`a dry run does not make the request ${method} ${pathname}`);
    }
    const first = await this.#once(method, path, body);
    if (first.status !== 429) return first.reply;
    // Wait for Retry-After once, then report whatever comes.
    const seconds = Number(first.retryAfter);
    const wait = Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds, MAX_WAIT_SECONDS) : 5;
    await this.#sleep(wait * 1000);
    return (await this.#once(method, path, body)).reply;
  }

  async #once(
    method: 'GET' | 'POST',
    path: string,
    body: unknown,
  ): Promise<{ status: number; retryAfter: string | null; reply: Reply }> {
    const url = new URL(path, this.#site);
    // Never a request to another host, whatever the path looked like.
    if (url.origin !== this.#site) throw new NotAllowed('a request to a host other than the site');
    let response: Response;
    try {
      response = await this.#fetch(url.href, {
        method,
        headers: {
          Authorization: this.#authorization,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.#timeoutMs),
        // A redirect would carry the credentials somewhere else.
        redirect: 'manual',
      });
    } catch (error) {
      throw new Unreachable(`Jira could not be reached (${describe(error)})`);
    }
    const retryAfter = response.headers.get('retry-after');
    const parsed = await readBody(response);
    return {
      status: response.status,
      retryAfter,
      reply: { status: response.status, ok: response.status >= 200 && response.status < 300, body: parsed },
    };
  }
}

/** A short reason with no request detail in it: a timeout, or the network's own error code and nothing else. */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return 'the request failed';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'the request timed out';
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  if (typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code)) return code;
  return 'the request failed';
}

async function readBody(response: Response): Promise<unknown> {
  if (!response.body) return undefined;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return undefined;
      }
      chunks.push(value);
    }
  } catch {
    return undefined;
  }
  if (total === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return undefined;
  }
}
