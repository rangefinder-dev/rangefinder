import { EventEmitter } from 'node:events';
import { createServer, type IncomingMessage, type RequestOptions, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { afterEach, expect, test } from 'vitest';
import { guardedFetch, OutboundRefused, PlatformLimits, pinnedFetch, WindowBudget } from './limits.js';

const PUBLIC = '93.184.216.34';
const OTHER_PUBLIC = '93.184.216.35';

const headersOf = (call: { options: RequestOptions } | undefined): Record<string, string> =>
  (call?.options.headers ?? {}) as Record<string, string>;

/** A fake connection: records the options it was made with and answers from a table. */
function fakeTransport(
  answer: (
    options: RequestOptions,
    body: string,
  ) => { status: number; headers?: Record<string, string>; body?: string },
) {
  const made: { options: RequestOptions; body: string; connectedTo: string[] }[] = [];
  const request = (options: RequestOptions, onResponse: (response: IncomingMessage) => void) => {
    const emitter = new EventEmitter() as EventEmitter & { write: (chunk: Buffer) => void; end: () => void };
    const chunks: Buffer[] = [];
    emitter.write = (chunk) => {
      chunks.push(chunk);
    };
    emitter.end = () => {
      const entry = { options, body: Buffer.concat(chunks).toString('utf8'), connectedTo: [] as string[] };
      made.push(entry);
      // What the connection would be told by the lookup it was given: where it would really connect.
      options.lookup?.(String(options.host), {}, (_error, address) => {
        entry.connectedTo.push(String(address));
      });
      const reply = answer(options, entry.body);
      const message = Object.assign(Readable.from([Buffer.from(reply.body ?? '')]), {
        statusCode: reply.status,
        statusMessage: '',
        headers: reply.headers ?? {},
      });
      onResponse(message as unknown as IncomingMessage);
    };
    return emitter as never;
  };
  return { request, made };
}

test('the name is resolved once, and the connection goes to the address that was checked, under the same name', async () => {
  let resolved = 0;
  const transport = fakeTransport(() => ({ status: 200, body: 'ok' }));
  const fetcher = pinnedFetch(
    {
      // A rebinding name: public the first time, inside the network the second.
      resolve: async () => (++resolved === 1 ? [PUBLIC] : ['10.0.0.5']),
    },
    { request: transport.request },
  );
  const response = await fetcher('https://rebind.example/path?q=1', {
    headers: { authorization: 'Bearer t' },
  });
  expect(await response.text()).toBe('ok');
  expect(resolved).toBe(1);
  const [call] = transport.made;
  expect(call?.connectedTo).toEqual([PUBLIC]);
  // The name stays the host (Host header, TLS server name), the address is only where it connects.
  expect(call?.options.host).toBe('rebind.example');
  expect(call?.options.path).toBe('/path?q=1');
  expect(call?.options.protocol).toBe('https:');
});

test('the lookup it hands the connection also answers the all-addresses form with that one address', async () => {
  const transport = fakeTransport(() => ({ status: 200 }));
  await pinnedFetch(
    { resolve: async () => [PUBLIC, OTHER_PUBLIC] },
    { request: transport.request },
  )('https://a.example/');
  const lookup = transport.made[0]?.options.lookup as (
    host: string,
    options: { all: true },
    callback: (error: Error | null, found: { address: string; family: number }[]) => void,
  ) => void;
  let found: { address: string; family: number }[] = [];
  lookup('a.example', { all: true }, (_error, answer) => {
    found = answer;
  });
  expect(found).toEqual([{ address: PUBLIC, family: 4 }]);
});

test('a name with any internal answer, or none, is refused before a connection is made', async () => {
  const transport = fakeTransport(() => ({ status: 200 }));
  for (const answers of [['10.0.0.5'], [PUBLIC, '169.254.169.254'], [], ['::1']]) {
    const fetcher = pinnedFetch({ resolve: async () => answers }, { request: transport.request });
    await expect(fetcher('https://x.example/')).rejects.toBeInstanceOf(OutboundRefused);
  }
  await expect(
    pinnedFetch({ resolve: async () => [PUBLIC] }, { request: transport.request })('https://localhost/'),
  ).rejects.toBeInstanceOf(OutboundRefused);
  await expect(
    pinnedFetch({ resolve: async () => [PUBLIC] }, { request: transport.request })('http://169.254.169.254/'),
  ).rejects.toThrow(/not a public one/);
  await expect(
    pinnedFetch({ resolve: async () => [PUBLIC] }, { request: transport.request })('ftp://x.example/'),
  ).rejects.toBeInstanceOf(OutboundRefused);
  expect(transport.made).toHaveLength(0);
});

test('a redirect is checked again, name by name: a hop to an internal name is refused', async () => {
  const transport = fakeTransport((options) =>
    options.host === 'start.example'
      ? { status: 302, headers: { location: 'https://inside.example/secret' } }
      : { status: 200, body: 'secret' },
  );
  const fetcher = pinnedFetch(
    { resolve: async (name) => (name === 'inside.example' ? ['192.168.1.9'] : [PUBLIC]) },
    { request: transport.request },
  );
  await expect(fetcher('https://start.example/')).rejects.toThrow(/points inside a network/);
  expect(transport.made.map((one) => one.options.host)).toEqual(['start.example']);
});

test('redirects: followed with a fresh check and no credential across origins; manual and error as asked; capped', async () => {
  const transport = fakeTransport((options) => {
    if (options.host === 'one.example')
      return { status: 301, headers: { location: 'https://two.example/next' } };
    return { status: 200, body: 'there' };
  });
  const fetcher = pinnedFetch({ resolve: async () => [PUBLIC] }, { request: transport.request });
  const followed = await fetcher('https://one.example/', { headers: { authorization: 'Basic abc' } });
  expect(await followed.text()).toBe('there');
  expect(transport.made.map((one) => one.options.host)).toEqual(['one.example', 'two.example']);
  expect(headersOf(transport.made[0]).authorization).toBe('Basic abc');
  expect(headersOf(transport.made[1]).authorization).toBeUndefined();

  const manual = await fetcher('https://one.example/', { redirect: 'manual' });
  expect(manual.status).toBe(301);
  await expect(fetcher('https://one.example/', { redirect: 'error' })).rejects.toThrow(/redirected/);

  const loop = fakeTransport(() => ({ status: 302, headers: { location: 'https://one.example/again' } }));
  await expect(
    pinnedFetch(
      { resolve: async () => [PUBLIC] },
      { request: loop.request, maxRedirects: 3 },
    )('https://one.example/'),
  ).rejects.toThrow(/Too many redirects/);
  expect(loop.made).toHaveLength(4);
});

test('a 303 turns a POST into a GET with no body', async () => {
  const transport = fakeTransport((options) =>
    options.method === 'POST' ? { status: 303, headers: { location: '/done' } } : { status: 200 },
  );
  const fetcher = pinnedFetch({ resolve: async () => [PUBLIC] }, { request: transport.request });
  await fetcher('https://one.example/form', { method: 'POST', body: 'a=1' });
  expect(transport.made.map((one) => [one.options.method, one.body, one.options.path])).toEqual([
    ['POST', 'a=1', '/form'],
    ['GET', '', '/done'],
  ]);
});

test('an allowed host is resolved and pinned but not judged; an allowed name still cannot use another address', async () => {
  const transport = fakeTransport(() => ({ status: 200 }));
  const fetcher = pinnedFetch(
    { allowHosts: ['jira.corp.example'], resolve: async () => ['10.1.2.3'] },
    { request: transport.request },
  );
  await fetcher('https://jira.corp.example/');
  expect(transport.made[0]?.connectedTo).toEqual(['10.1.2.3']);
  await expect(fetcher('https://other.corp.example/')).rejects.toBeInstanceOf(OutboundRefused);
});

test('guardedFetch with a deny list and no inner fetch is pinned, and spends the budget for each hop', async () => {
  const transport = fakeTransport((options) =>
    options.host === 'one.example'
      ? { status: 302, headers: { location: 'https://two.example/' } }
      : { status: 200 },
  );
  const budget = new WindowBudget({ limit: 2, windowMs: 60_000 });
  const guarded = guardedFetch({
    key: 't',
    budget,
    deny: { resolve: async () => [PUBLIC] },
    pin: { request: transport.request },
  });
  expect((await guarded('https://one.example/')).status).toBe(200);
  // Two hops used both units: the next call is refused before any connection.
  await expect(guarded('https://one.example/')).rejects.toThrow(/budget is used up/);
  expect(transport.made).toHaveLength(2);
  // A refused host costs nothing.
  const refusing = guardedFetch({
    key: 'u',
    budget: new WindowBudget({ limit: 1, windowMs: 60_000 }),
    deny: { resolve: async () => ['10.0.0.1'] },
    pin: { request: transport.request },
  });
  await expect(refusing('https://x.example/')).rejects.toBeInstanceOf(OutboundRefused);
  await expect(refusing('https://x.example/')).rejects.toBeInstanceOf(OutboundRefused);
});

test('with an inner fetch, or pin false, guardedFetch keeps to check-then-connect as before', async () => {
  const seen: string[] = [];
  const inner = (async (input: string) => {
    seen.push(String(input));
    return new Response('inner');
  }) as unknown as typeof fetch;
  const deny = { resolve: async () => [PUBLIC] };
  expect(await (await guardedFetch({ inner, key: 'k', deny })('https://a.example/')).text()).toBe('inner');
  const real = globalThis.fetch;
  globalThis.fetch = inner;
  try {
    expect(await (await guardedFetch({ key: 'k', deny, pin: false })('https://b.example/')).text()).toBe(
      'inner',
    );
  } finally {
    globalThis.fetch = real;
  }
  expect(seen).toEqual(['https://a.example/', 'https://b.example/']);
});

test("PlatformLimits pins a tenant's connections unless told not to", () => {
  expect(new PlatformLimits({ denyPrivate: {} }).outboundFor('acme')?.fetch).not.toBe(globalThis.fetch);
});

// A real connection, to a real local server, by an address the name never resolved to.
let server: Server | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

test('over a real socket: connects to the pinned address and sends the name as Host, decodes gzip, streams the body', async () => {
  const seen: { host: string | undefined; ae: string | undefined }[] = [];
  server = createServer((request, response) => {
    seen.push({ host: request.headers.host, ae: request.headers['accept-encoding'] as string | undefined });
    response.writeHead(200, {
      'content-encoding': 'gzip',
      'content-type': 'text/plain',
      'set-cookie': ['a=1', 'b=2'],
    });
    response.end(gzipSync('hello from the pinned address'));
  });
  await new Promise<void>((done) => server?.listen(0, '127.0.0.1', done));
  const { port } = (server as Server).address() as AddressInfo;
  let resolved = 0;
  const fetcher = pinnedFetch({
    // The name does not exist anywhere: only the pinned address can have answered.
    allowHosts: ['rebound.test'],
    resolve: async () => {
      resolved += 1;
      return ['127.0.0.1'];
    },
  });
  const response = await fetcher(`http://rebound.test:${port}/x`);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe('hello from the pinned address');
  expect(response.headers.get('content-encoding')).toBeNull();
  expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
  expect(seen[0]?.host).toBe(`rebound.test:${port}`);
  expect(resolved).toBe(1);
});

test('over a real socket: a refused address never connects, and an abort rejects', async () => {
  let connections = 0;
  server = createServer((_request, response) => {
    connections += 1;
    setTimeout(() => response.end('late'), 500);
  });
  await new Promise<void>((done) => server?.listen(0, '127.0.0.1', done));
  const { port } = (server as Server).address() as AddressInfo;
  await expect(
    pinnedFetch({ resolve: async () => ['127.0.0.1'] })(`http://loop.example:${port}/`),
  ).rejects.toBeInstanceOf(OutboundRefused);
  expect(connections).toBe(0);
  const controller = new AbortController();
  const pending = pinnedFetch({ allowHosts: ['slow.test'], resolve: async () => ['127.0.0.1'] })(
    `http://slow.test:${port}/`,
    { signal: controller.signal },
  );
  setTimeout(() => controller.abort(), 50);
  await expect(pending).rejects.toBeDefined();
});

test('an answer that grows past the cap is cut off, whether it is plain or a small compressed bomb', async () => {
  // A tenant may point a connection at a server of its own. One that answers with endless data,
  // or a few kilobytes that unpack to gigabytes, must not be read into this process whole.
  const bomb = gzipSync(Buffer.alloc(4 * 1024 * 1024));
  expect(bomb.length).toBeLessThan(20_000);
  const transport = fakeTransport((_options) => ({
    status: 200,
    headers: { 'content-encoding': 'gzip' },
    body: bomb as unknown as string,
  }));
  const fetcher = pinnedFetch(
    { resolve: async () => [PUBLIC] },
    { request: transport.request, maxResponseBytes: 1024 * 1024 },
  );
  const response = await fetcher('https://bomb.example/');
  await expect(response.arrayBuffer()).rejects.toThrow();
  // Under the cap it is read as before.
  const small = fakeTransport(() => ({ status: 200, body: 'x'.repeat(1000) }));
  const ok = await pinnedFetch(
    { resolve: async () => [PUBLIC] },
    { request: small.request, maxResponseBytes: 1024 * 1024 },
  )('https://small.example/');
  expect((await ok.text()).length).toBe(1000);
});
