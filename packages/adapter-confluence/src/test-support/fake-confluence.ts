/**
 * A stand-in for Confluence Cloud's REST API v2, as far as this adapter uses it. The shapes are
 * written from memory of the documentation and have not been checked against a real site.
 */
export interface FakePage {
  id: string;
  title: string;
  spaceKey: string;
  /** Storage format. */
  body: string;
  status?: string;
}

export interface SeenRequest {
  url: string;
  authorization: string | null;
  redirect: string | undefined;
  method: string;
  hasSignal: boolean;
}

export interface FakeConfluence {
  fetch: typeof fetch;
  requests: SeenRequest[];
  /** Every request fails as the network would. */
  down: boolean;
  /** Every request is answered with a redirect to this address. */
  redirectTo: string | null;
  /** What a page request is answered with instead of the page, when set. */
  pageAnswer: ((id: string) => Response) | null;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function fakeConfluence(baseUrl: string, pages: FakePage[]): FakeConfluence {
  const spaceIds = new Map<string, string>();
  for (const page of pages) {
    if (!spaceIds.has(page.spaceKey)) spaceIds.set(page.spaceKey, String(1000 + spaceIds.size));
  }
  const fake: FakeConfluence = {
    requests: [],
    down: false,
    redirectTo: null,
    pageAnswer: null,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      fake.requests.push({
        url,
        authorization: headers.get('authorization'),
        redirect: init?.redirect,
        method: init?.method ?? 'GET',
        hasSignal: init?.signal != null,
      });
      if (fake.down) throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
      if (fake.redirectTo !== null) {
        // What Node's fetch does with `redirect: 'error'`; anything else would have followed it.
        if (init?.redirect === 'error') {
          throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
        }
        return json({ followed: fake.redirectTo });
      }
      if (!url.startsWith(`${baseUrl}/`)) return json({ message: 'no such site' }, 404);
      const path = url.slice(baseUrl.length);
      const page = /^\/wiki\/api\/v2\/pages\/(\d+)\?body-format=storage$/.exec(path);
      if (page) {
        const id = page[1] as string;
        if (fake.pageAnswer) return fake.pageAnswer(id);
        const found = pages.find((p) => p.id === id);
        if (!found) return json({ errors: [{ status: 404, title: 'Not Found' }] }, 404);
        return json({
          id: found.id,
          status: found.status ?? 'current',
          title: found.title,
          spaceId: spaceIds.get(found.spaceKey),
          body: { storage: { representation: 'storage', value: found.body } },
        });
      }
      const space = /^\/wiki\/api\/v2\/spaces\/(\d+)$/.exec(path);
      if (space) {
        const key = [...spaceIds].find(([, id]) => id === space[1])?.[0];
        if (!key) return json({ errors: [{ status: 404 }] }, 404);
        return json({ id: space[1], key, name: `Space ${key}` });
      }
      return json({ message: 'unknown path' }, 404);
    }) as typeof fetch,
  };
  return fake;
}
