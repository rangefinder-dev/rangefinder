/*
 * Reading what a link points at, for the walk of the board: does it still answer, did it move, does
 * it refuse us. Read-only and bounded, and everything is a fixed rule:
 *
 *  - Only hosts the config lists (`specify.linkReading.hosts`) are ever called, and only over https,
 *    on the default port, with no credentials in the address. A redirect is followed by hand for at
 *    most three hops, and only to a listed host: a hop anywhere else is reported and not followed.
 *  - Every call goes through the `fetch` this reader is given, which for a tenant on a shared server
 *    is the tenant's guarded fetch (deny list, pinned connection, outbound budget). Nothing here
 *    builds a connection of its own.
 *  - No cookie and no credential is sent. A time limit on each call, a cap on how many bytes of the
 *    answer are read (the rest is dropped as it arrives), and a cap on how many links one walk reads.
 *  - What comes back is DATA: the status, and the page's title as bounded plain text. It is shown to
 *    people as text. It is never given to a model and never read as an instruction.
 */

export type LinkReachState = 'ok' | 'redirected' | 'dead' | 'denied' | 'unreachable' | 'not_read';

export interface LinkReach {
  state: LinkReachState;
  /** A fixed sentence about the state. Never text from the other side. */
  words: string;
  /** The page's title, as bounded plain text, for an answer that was fine. Data. */
  title?: string;
}

export interface LinkReaderOptions {
  /** The hosts that may be called: exact, lower case, no port. Anything else is "not read". */
  hosts: readonly string[];
  fetch: typeof fetch;
  timeoutMs: number;
  /** Most bytes of an answer that are read. */
  maxBytes: number;
  /** How long an answer is kept before the link is asked again. */
  cacheMs: number;
  now?: () => number;
  /** Most redirects followed by hand. Default 3. */
  maxRedirects?: number;
}

export interface LinkReader {
  read(url: string): Promise<LinkReach>;
}

const MAX_CACHED = 500;
const MAX_TITLE = 120;

const WORDS: Record<LinkReachState, string> = {
  ok: 'The link answers.',
  redirected: 'The link has moved: it now answers from another address.',
  dead: 'The link no longer answers: the page is not there.',
  denied:
    'The link refuses access, or wants a sign-in. Rangefinder sends no credentials, so it could not look.',
  unreachable: 'The link could not be reached just now, or answered with an error.',
  not_read: 'The link was not read.',
};
const NOT_LISTED = 'The link was not read: its host is not one the config lists for reading.';
const NOT_HTTPS = 'The link was not read: only https addresses with no sign-in in them are read.';
const MOVED_AWAY =
  'The link has moved to a host the config does not list for reading, so it was not followed.';
const REFUSED =
  'The link was not read: the platform does not allow that address, or its outbound budget is used up.';

const reach = (state: LinkReachState, words = WORDS[state], title?: string): LinkReach => ({
  state,
  words,
  ...(title ? { title } : {}),
});

/** The title of an HTML page as plain text: tags and control characters gone, spaces collapsed, cut short. */
export function titleOf(html: string): string | undefined {
  const found = /<title[^>]*>([^<]{0,400})/i.exec(html);
  if (!found?.[1]) return undefined;
  const plain = found[1]
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed.
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain === '') return undefined;
  return plain.length <= MAX_TITLE ? plain : `${plain.slice(0, MAX_TITLE - 1)}…`;
}

/** Whether `url` may be called at all: https, the default port, no credentials, a listed host. */
function callable(url: URL, hosts: ReadonlySet<string>): 'yes' | 'unlisted' | 'unsafe' {
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '') {
    return 'unsafe';
  }
  return hosts.has(url.hostname.toLowerCase()) ? 'yes' : 'unlisted';
}

async function readBounded(response: Response, maxBytes: number): Promise<string> {
  const body = response.body;
  if (!body) return '';
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let seen = 0;
  let text = '';
  try {
    while (seen < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const room = Math.min(value.byteLength, maxBytes - seen);
      seen += room;
      text += decoder.decode(value.subarray(0, room), { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return text;
}

export function makeLinkReader(options: LinkReaderOptions): LinkReader {
  const hosts = new Set(options.hosts.map((host) => host.toLowerCase()));
  const now = options.now ?? Date.now;
  const limit = options.maxRedirects ?? 3;
  const cache = new Map<string, { at: number; answer: LinkReach }>();

  const once = async (start: URL): Promise<LinkReach> => {
    let url = start;
    let moved = false;
    for (let hop = 0; ; hop += 1) {
      const may = callable(url, hosts);
      if (may === 'unsafe') return reach('not_read', NOT_HTTPS);
      if (may === 'unlisted')
        return reach(moved ? 'redirected' : 'not_read', moved ? MOVED_AWAY : NOT_LISTED);
      let response: Response;
      try {
        response = await options.fetch(url.href, {
          method: 'GET',
          redirect: 'manual',
          credentials: 'omit',
          headers: { accept: 'text/html,text/plain;q=0.9,*/*;q=0.1', 'user-agent': 'Rangefinder-link-check' },
          signal: AbortSignal.timeout(options.timeoutMs),
        });
      } catch (error) {
        if ((error as { name?: string } | null)?.name === 'OutboundRefused')
          return reach('not_read', REFUSED);
        return reach('unreachable');
      }
      const status = response.status;
      if (status >= 300 && status < 400) {
        await response.body?.cancel().catch(() => undefined);
        const location = response.headers.get('location');
        if (!location || hop >= limit) return reach('unreachable');
        try {
          url = new URL(location, url);
        } catch {
          return reach('unreachable');
        }
        moved = true;
        continue;
      }
      if (status === 404 || status === 410) {
        await response.body?.cancel().catch(() => undefined);
        return reach('dead');
      }
      if (status === 401 || status === 403) {
        await response.body?.cancel().catch(() => undefined);
        return reach('denied');
      }
      if (status < 200 || status >= 300) {
        await response.body?.cancel().catch(() => undefined);
        return reach('unreachable');
      }
      let title: string | undefined;
      if (/^text\/html\b/i.test(response.headers.get('content-type') ?? '')) {
        try {
          title = titleOf(await readBounded(response, options.maxBytes));
        } catch {
          title = undefined;
        }
      } else {
        await response.body?.cancel().catch(() => undefined);
      }
      return moved ? reach('redirected', WORDS.redirected, title) : reach('ok', WORDS.ok, title);
    }
  };

  return {
    async read(raw) {
      const at = now();
      const kept = cache.get(raw);
      if (kept && at - kept.at < options.cacheMs) return kept.answer;
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        return reach('not_read', NOT_HTTPS);
      }
      const answer = await once(url);
      if (cache.size >= MAX_CACHED) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(raw, { at, answer });
      return answer;
    },
  };
}
