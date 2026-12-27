import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { composeLive, RangefinderConfigSchema, settingSchemas } from '@rangefinder-dev/compose';
import { newKey, openMemoryStore, readKey } from '@rangefinder-dev/store';
import { describe, expect, test } from 'vitest';
import { createApp } from './app.js';

/**
 * Hostile input to every route the app registers, found from the router so a new route is covered the day
 * it is added: the wrong verb, a body that is not JSON (or not the right JSON), a body past the limit, and
 * path parameters built to break out of a path or a query. Whatever is sent, the answer is a client error
 * or a refusal in JSON, never a server error, and it never carries a stack trace or the text of the failure.
 * Who may call which route is route-authorization.test.ts's business, not this file's.
 */

const ADA = 'ada.admin@example.com';
const VERBS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

function build() {
  const dir = mkdtempSync(join(tmpdir(), 'rf-hostile-'));
  const config = RangefinderConfigSchema.parse({
    modules: {
      plan: true,
      review: false,
      boardSummary: true,
      release: true,
      specify: true,
      reporting: true,
      operate: true,
      roadmap: true,
    },
    tracker: { kind: 'memory' },
    identity: {
      kind: 'trusted-proxy',
      header: 'x-proxy-assertion',
      jwksUrl: 'https://proxy.example/keys',
      issuer: 'https://proxy.example',
      audience: 'rangefinder',
    },
    admins: [ADA],
    store: { path: join(dir, 'store', 'store.db'), keyEnv: 'STORE_KEY' },
    plan: {
      serverDraft: {
        dir: join(dir, 'clones'),
        allowedModelHosts: ['api.model.example'],
        allowedGitHosts: ['git.example.com'],
        allowedRepos: ['insurer/*'],
      },
    },
  });
  const store = openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() });
  const live = composeLive(config, {}, { store, logError: () => {} });
  const identity = {
    identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
      const email = headers['x-test-email'];
      return email ? { id: email, name: email, email, emailVerified: true } : null;
    },
  };
  return createApp({ ...live.deps(), identity }, { live, logError: () => {} });
}

const app = build();
const routes = [
  ...new Set(
    app.routes
      .filter((route) => route.method !== 'ALL' && route.path.startsWith('/api'))
      .map((route) => `${route.method} ${route.path}`),
  ),
].sort();
const verbsByPath = new Map<string, Set<string>>();
for (const route of routes) {
  const [method = '', path = ''] = route.split(' ');
  verbsByPath.set(path, (verbsByPath.get(path) ?? new Set()).add(method));
}
const withBody = routes.filter((route) => /^(POST|PUT|PATCH) /.test(route));
const withParams = routes.filter((route) => route.includes(':'));

const fill = (path: string, value: string) =>
  path
    .replace(/\{[^}]*\}/g, '')
    .replace(':owner', 'o')
    .replace(':repo', 'r')
    .replace(':number', '1')
    .replace(/:\w+/g, value);

async function send(method: string, path: string, init: { body?: string; contentType?: string } = {}) {
  const res = await app.request(path, {
    method,
    headers: {
      'x-test-email': ADA,
      ...(init.body === undefined ? {} : { 'content-type': init.contentType ?? 'application/json' }),
    },
    ...(init.body === undefined ? {} : { body: init.body }),
  });
  return { status: res.status, text: await res.text() };
}

/** What a safe answer looks like: not a server error, and nothing of the machinery in the words. */
function expectSafe(result: { status: number; text: string }) {
  expect(result.status).toBeLessThan(500);
  expect(result.text).not.toMatch(/\n\s+at .*\(|node_modules|\.ts:\d+|SyntaxError|TypeError|ZodError/);
}

describe('the wrong verb', () => {
  // A literal path can be taken by another route's parameter (DELETE /api/settings/drift is DELETE /api/settings/:key).
  const served = (verb: string, concrete: string) =>
    routes.some((route) => {
      const [method = '', path = ''] = route.split(' ');
      return method === verb && new RegExp(`^${path.replace(/:\w+/g, '[^/]+')}$`).test(concrete);
    });
  const cases = [...verbsByPath].flatMap(([path]) =>
    VERBS.filter((verb) => !served(verb, fill(path, 'X-1'))).map((verb) => [verb, path] as const),
  );
  test('there are wrong verbs to try', () => expect(cases.length).toBeGreaterThan(100));
  test.each(cases)('%s %s is not served as another verb would be', async (verb, path) => {
    const result = await send(
      verb,
      fill(path, 'X-1'),
      verb === 'GET' || verb === 'DELETE' ? {} : { body: '{}' },
    );
    expect([404, 405]).toContain(result.status);
  });
});

describe('a body that is not what the route takes', () => {
  const bodies: Array<[string, string]> = [
    ['empty', ''],
    ['not JSON', '{not json'],
    ['truncated', '{"a":'],
    ['null', 'null'],
    ['a string', '"text"'],
    ['a number', '42'],
    ['an array', '[1,2,3]'],
    ['an array of objects', '[{"a":1}]'],
    ['an empty object', '{}'],
    ['deeply nested', `${'{"a":'.repeat(500)}1${'}'.repeat(500)}`],
    ['a prototype key', '{"__proto__":{"admin":true},"constructor":{"prototype":{"x":1}}}'],
    ['wrong types', '{"key":{"x":1},"value":[1],"text":42,"note":null,"name":false}'],
    ['control characters', '{"text":"\\u0000\\u001b[31m\\u202e"}'],
  ];
  const cases = withBody.flatMap((route) => bodies.map(([label, body]) => [route, label, body] as const));
  test.each(cases)('%s with %s is refused in plain JSON, not a server error', async (route, _label, body) => {
    const [method = 'POST', path = ''] = route.split(' ');
    const result = await send(method, fill(path, 'X-1'), { body });
    expectSafe(result);
  });

  test.each(withBody)('%s with a body that says it is plain text is not a server error', async (route) => {
    const [method = 'POST', path = ''] = route.split(' ');
    expectSafe(await send(method, fill(path, 'X-1'), { body: '{"a":1}', contentType: 'text/plain' }));
  });
});

describe('a body past the limit', () => {
  const gather = /\/specify\/gather$/;
  const usual = withBody.filter((route) => !gather.test(route));
  test.each(usual)('%s is refused as too large before it is read', async (route) => {
    const [method = 'POST', path = ''] = route.split(' ');
    const result = await send(method, fill(path, 'X-1'), {
      body: JSON.stringify({ text: 'a'.repeat(1_000_100) }),
    });
    expect(result.status).toBe(413);
    expect(JSON.parse(result.text)).toEqual({ error: 'too_large' });
  });

  test('the gather route allows more than the usual limit and still has one', async () => {
    const path = '/api/slices/X-1/specify/gather';
    const between = await send('POST', path, { body: JSON.stringify({ text: 'a'.repeat(1_500_000) }) });
    expect(between.status).not.toBe(413);
    const over = await send('POST', path, { body: JSON.stringify({ text: 'a'.repeat(3_000_100) }) });
    expect(over.status).toBe(413);
  });

  test('a body is cut off on its size as sent, whatever the header says', async () => {
    const res = await app.request('/api/slices/X-1/claim', {
      method: 'POST',
      headers: { 'x-test-email': ADA, 'content-type': 'application/json', 'content-length': '2' },
      body: 'a'.repeat(1_100_000),
    });
    expect(res.status).toBeLessThan(500);
  });
});

describe('path parameters built to break out', () => {
  const hostile = [
    '..%2F..%2Fetc%2Fpasswd',
    '%00',
    '%2e%2e',
    encodeURIComponent("'; DROP TABLE slices; --"),
    encodeURIComponent('" OR 1=1 --'),
    encodeURIComponent('project = X OR 1=1'),
    encodeURIComponent('<script>alert(1)</script>'),
    encodeURIComponent('A'.repeat(5000)),
    encodeURIComponent('\u202e\u0000\n\r'),
    '%',
    '%zz',
  ];
  const cases = withParams.flatMap((route) => hostile.map((value) => [route, value] as const));
  test.each(cases)('%s with %s is not a server error', async (route, value) => {
    const [method = 'GET', path = ''] = route.split(' ');
    const body = method === 'GET' || method === 'DELETE' ? {} : { body: '{}' };
    const result = await send(method, fill(path, value), body);
    expectSafe(result);
  });
});

describe('query strings built to break out', () => {
  const gets = routes.filter((route) => route.startsWith('GET ') && !route.includes(':'));
  const queries = [
    '?team=%00',
    '?team=../../x',
    `?team=${'A'.repeat(5000)}`,
    '?limit=-1',
    '?limit=NaN',
    '?days=1e999',
    '?a=1&a=2&a=3',
  ];
  const cases = gets.flatMap((route) => queries.map((query) => [route, query] as const));
  test.each(cases)('%s%s is not a server error', async (route, query) => {
    const [, path = ''] = route.split(' ');
    expectSafe(await send('GET', `${path}${query}`));
  });
});
