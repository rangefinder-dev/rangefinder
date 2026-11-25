import { isLinkUrl } from '@rangefinder-dev/core';
import {
  type DocumentPage,
  DocumentRefusedError,
  type Documents,
  MAX_DOCUMENT_LINK_CHARS,
  MAX_DOCUMENT_TEXT_CHARS,
  MAX_DOCUMENT_TITLE_CHARS,
  PortUnavailableError,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { type ConfluenceConfig, SPACE_KEY } from './config.js';
import { MAX_STORAGE_CHARS, StorageRefusedError, storageToTextYielding } from './storage-text.js';

/*
 * Pages of Confluence Cloud, read by link. Read-only: every request is a GET.
 *
 * The request and response shapes are written from memory of Confluence Cloud's REST API v2
 * (GET /wiki/api/v2/pages/{id}?body-format=storage and GET /wiki/api/v2/spaces/{id}). They have
 * NOT been checked against a real site. See "Not yet proved" in docs/specify.md.
 */

/** A page in storage format is far smaller than this; a larger answer is not read. */
const MAX_PAGE_BYTES = 2_000_000;
const MAX_SPACE_BYTES = 100_000;

export interface ConfluenceCredentials {
  email: string;
  token: string;
}

export interface ConfluenceOptions {
  fetch?: typeof fetch;
}

const PageSchema = z.object({
  id: z.string().regex(/^\d{1,20}$/),
  status: z.string().max(40).optional(),
  title: z.string().max(10_000),
  spaceId: z.union([z.string().regex(/^\d{1,20}$/), z.number().int().min(0)]),
  body: z.object({ storage: z.object({ value: z.string() }) }),
});
const SpaceSchema = z.object({ key: z.string().max(300) });

const unavailable = (why: string) => new PortUnavailableError('documents', new Error(why));

/** A short reason with nothing of the request in it. */
function describeFailure(error: unknown): string {
  if (!(error instanceof Error)) return 'the request failed';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'the request timed out';
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  if (typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code)) return code;
  if (error.cause instanceof Error && /redirect/i.test(error.cause.message)) {
    return 'the address answered with a redirect, which is never followed';
  }
  return 'the request failed';
}

/** What a link names: a page by number, with the space the link says it is in when it says. */
export type NamedPage = { id: string; space: string | null };

/**
 * The page a link names, or why it names none. Nothing is asked of anyone here: the link is read
 * as written. Accepted are the addresses people copy from a browser:
 *
 * - `/wiki/spaces/<KEY>/pages/<number>`, followed by anything at all (the title, a query, a
 *   fragment), none of which is validated, used or sent;
 * - `/wiki/pages/viewpage.action?pageId=<number>`, which names no space.
 *
 * A short link (`/wiki/x/<code>`) is refused as such: its code would have to be decoded by a rule
 * this adapter could not confirm, or followed, and redirects are never followed.
 */
export function pageOfLink(
  link: unknown,
  baseUrl: string,
): NamedPage | 'other_site' | 'space_not_allowed' | 'short_link' | 'not_a_page' {
  if (typeof link !== 'string' || link.length > MAX_DOCUMENT_LINK_CHARS) return 'other_site';
  // Absolute https, with a host that is exactly what is written: nothing a parser had to repair.
  if (!isLinkUrl(link) || link.includes('\\')) return 'other_site';
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return 'other_site';
  }
  if (url.origin !== baseUrl || !link.startsWith(baseUrl)) return 'other_site';
  // The path exactly as written, not as a parser would tidy it: ".." is never resolved.
  const written = link.slice(baseUrl.length);
  const page = /^\/wiki\/spaces\/([^/?#]+)\/pages\/(\d{1,20})(?:[/?#]|$)/.exec(written);
  if (page) {
    const [, space, id] = page as unknown as [string, string, string];
    // A key that is not a key as written (encoded, or with dots that climb) names no space here.
    if (!SPACE_KEY.test(space) || space.includes('..')) return 'space_not_allowed';
    return { space, id };
  }
  if (/^\/wiki\/pages\/viewpage\.action\?/.test(written)) {
    const id = new URLSearchParams((written.split('#')[0] ?? '').slice(written.indexOf('?') + 1)).getAll(
      'pageId',
    );
    const [only] = id;
    return id.length === 1 && only !== undefined && /^\d{1,20}$/.test(only)
      ? { space: null, id: only }
      : 'not_a_page';
  }
  if (/^\/wiki\/x\/[^/?#]+/.test(written) || /^\/x\/[^/?#]+/.test(written)) return 'short_link';
  return 'not_a_page';
}

export class ConfluenceDocuments implements Documents {
  readonly #config: ConfluenceConfig;
  readonly #authorization: string;
  readonly #fetch: typeof fetch;

  constructor(config: ConfluenceConfig, credentials: ConfluenceCredentials, options: ConfluenceOptions = {}) {
    this.#config = config;
    this.#authorization = `Basic ${Buffer.from(`${credentials.email}:${credentials.token}`).toString('base64')}`;
    this.#fetch = options.fetch ?? fetch;
  }

  async fetchPage(link: string): Promise<DocumentPage> {
    const { baseUrl, allowedSpaces } = this.#config;
    const named = pageOfLink(link, baseUrl);
    if (typeof named === 'string') throw new DocumentRefusedError(named);
    // Before anything is asked: a link that names a space which is not listed is never looked up.
    if (named.space !== null && !allowedSpaces.includes(named.space)) {
      throw new DocumentRefusedError('space_not_allowed');
    }

    const raw = await this.#get(`/wiki/api/v2/pages/${named.id}?body-format=storage`, MAX_PAGE_BYTES);
    if (raw === null) throw new DocumentRefusedError('not_found');
    const page = PageSchema.safeParse(raw);
    if (!page.success) throw unavailable('Confluence answered in a shape this adapter does not understand');
    // Only what is published: a draft or a page in the bin is not there to be read.
    if (page.data.status !== undefined && page.data.status !== 'current') {
      throw new DocumentRefusedError('not_found');
    }

    // Where the page really is, asked of the site, decides: the space in a link is only what the
    // link says (a page may have moved, and a link by number says nothing at all).
    const spaceRaw = await this.#get(`/wiki/api/v2/spaces/${page.data.spaceId}`, MAX_SPACE_BYTES);
    const space = SpaceSchema.safeParse(spaceRaw);
    if (spaceRaw === null || !space.success || !allowedSpaces.includes(space.data.key)) {
      throw new DocumentRefusedError('space_not_allowed');
    }

    // Refused on its length before any work is done on it, and reduced with a time limit, giving
    // the event loop its turn: one page must not hold up everyone else's requests.
    const storage = page.data.body.storage.value;
    if (storage.length > MAX_STORAGE_CHARS) throw new DocumentRefusedError('too_large');
    let text: string;
    try {
      text = await storageToTextYielding(storage, { maxOutputChars: MAX_DOCUMENT_TEXT_CHARS });
    } catch (error) {
      if (error instanceof StorageRefusedError) throw new DocumentRefusedError('too_large');
      throw error;
    }
    if (text.length > MAX_DOCUMENT_TEXT_CHARS) throw new DocumentRefusedError('too_large');
    return {
      title: oneLine(page.data.title, MAX_DOCUMENT_TITLE_CHARS) || 'Untitled page',
      text,
      // Built here from the configuration, the page's true space and its number: never the link as given.
      url: `${baseUrl}/wiki/spaces/${space.data.key}/pages/${named.id}`,
    };
  }

  /**
   * One GET of a path this adapter wrote itself, under the configured site and nowhere else. Null
   * for a 404. The body is read up to `max` bytes and no further.
   */
  async #get(path: string, max: number): Promise<unknown> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#config.baseUrl}${path}`, {
        method: 'GET',
        headers: { accept: 'application/json', authorization: this.#authorization },
        redirect: 'error',
        signal: AbortSignal.timeout(this.#config.timeoutSeconds * 1000),
      });
    } catch (error) {
      throw unavailable(`Confluence could not be reached: ${describeFailure(error)}`);
    }
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw unavailable(
        response.status === 401 || response.status === 403
          ? `Confluence refused the credentials, or they may not read this (status ${response.status})`
          : `Confluence answered with status ${response.status}`,
      );
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (response.body) {
      const reader = response.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > max) {
            await reader.cancel().catch(() => undefined);
            // Refused, not cut: the part that was read is thrown away.
            throw new DocumentRefusedError('too_large');
          }
          chunks.push(value);
        }
      } catch (error) {
        if (error instanceof DocumentRefusedError) throw error;
        throw unavailable(`Confluence could not be reached: ${describeFailure(error)}`);
      }
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw unavailable('Confluence answered with something that is not JSON');
    }
  }
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
