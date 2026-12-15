import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { InMemorySourceControl, InMemoryTracker } from '@rangefinder-dev/adapter-memory';
import {
  ConfigError,
  compose,
  type Deps,
  loadConfig,
  RangefinderConfigSchema,
} from '@rangefinder-dev/compose';
import {
  MeResponseSchema,
  SliceDetailResponseSchema,
  SlicePullRequestsResponseSchema,
  SlicesResponseSchema,
  STAGES,
  TeamsResponseSchema,
} from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test, vi } from 'vitest';
import { createApp } from './app.js';
import { BoardResponseSchema } from './board.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const demoDeps = (): Deps => compose(loadConfig(DEMO));
const quiet = { logError: () => {} };

test('healthz', async () => {
  const res = await createApp(demoDeps()).request('/healthz');
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ status: 'ok', version: '0.0.0-dev' });
});

test('healthz reports the version it was built as, so a deploy can be confirmed', async () => {
  const res = await createApp(demoDeps(), { version: '1.2.3+abc1234' }).request('/healthz');
  expect(await res.json()).toEqual({ status: 'ok', version: '1.2.3+abc1234' });
});

test('me returns the local user and modules', async () => {
  const body = MeResponseSchema.parse(await (await createApp(demoDeps()).request('/api/me')).json());
  expect(body.user.name).toBe('Demo User');
  expect(body.modules).toEqual({ plan: false, review: true, boardSummary: true });
});

test('slices excludes released and carries progress and feature', async () => {
  const body = SlicesResponseSchema.parse(await (await createApp(demoDeps()).request('/api/slices')).json());
  const claim = body.slices.find((s) => s.key === 'CLAIM-1');
  expect(claim?.progress).toEqual({ total: 4, teamDone: 1 });
  expect(claim?.feature?.title).toBe('Make a claim');
  expect(body.slices.every((s) => s.stage !== 'released')).toBe(true);
  expect(body.slices.find((s) => s.key === 'OPS-7')?.feature).toBeNull();
});

test('slices are ordered nearest-to-done first, then by key', async () => {
  const body = SlicesResponseSchema.parse(await (await createApp(demoDeps()).request('/api/slices')).json());
  expect(body.slices.map((s) => s.key)).toEqual([
    'QUOTE-5',
    'QUOTE-3',
    'QUOTE-4',
    'CLAIM-3',
    'CLAIM-4',
    'CLAIM-5',
    'CLAIM-1',
    'CLAIM-2',
    'QUOTE-2',
    'RENEW-1',
    // The sample's spike: listed like any work, in the order of its stage and key.
    'CLAIM-15',
    'CLAIM-20',
    // The sample's sliced feature has two slices: sliced, none promised.
    'ADDON-1',
    'ADDON-2',
    'RENEW-3',
    // And its enabling work.
    'CLAIM-16',
    'END-1',
    'END-2',
    'RENEW-4',
    'OPS-7',
    'RENEW-2',
  ]);
  const indexes = body.slices.map((s) => STAGES.indexOf(s.stage));
  expect(indexes).toEqual([...indexes].sort((a, b) => b - a));
});

test('the default team in config filters the list when no team is asked for', async () => {
  const deps = demoDeps();
  const app = createApp({ ...deps, config: { ...deps.config, defaultTeam: 'sales' } });
  const body = SlicesResponseSchema.parse(await (await app.request('/api/slices')).json());
  expect(body.slices.map((s) => s.key)).toEqual([
    'QUOTE-5',
    'QUOTE-3',
    'QUOTE-4',
    'QUOTE-2',
    'RENEW-1',
    'ADDON-1',
    'ADDON-2',
    'RENEW-3',
    'END-1',
    'END-2',
    'RENEW-4',
    'OPS-7',
    'RENEW-2',
  ]);
});

test('one slice returns its feature and tasks', async () => {
  const res = await createApp(demoDeps()).request('/api/slices/CLAIM-1');
  expect(res.status).toBe(200);
  const body = SliceDetailResponseSchema.parse(await res.json());
  expect(body.tasks).toHaveLength(4);
  expect(body.feature?.key).toBe('CLAIM');
  expect(body.slice.examples).toHaveLength(2);
});

test('a slice with no feature and no examples is returned as it is', async () => {
  const body = SliceDetailResponseSchema.parse(
    await (await createApp(demoDeps()).request('/api/slices/OPS-7')).json(),
  );
  expect(body.feature).toBeNull();
  expect(body.slice.examples).toEqual([]);
  expect(body.tasks).toEqual([]);
});

test('unknown slice is 404 with slice_not_found', async () => {
  const res = await createApp(demoDeps()).request('/api/slices/NOPE-1');
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ error: 'slice_not_found', key: 'NOPE-1' });
});

test('an unknown /api path is a JSON 404, never the web page', async () => {
  const res = await createApp(demoDeps()).request('/api/nope');
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ error: 'not_found' });
});

test('tracker failure is 502 tracker_unavailable', async () => {
  const deps = demoDeps();
  const app = createApp(deps, quiet);
  for (const path of ['/api/slices', '/api/slices/CLAIM-1']) {
    (deps.tracker as InMemoryTracker).failNextCall();
    const res = await app.request(path);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'tracker_unavailable' });
  }
});

test('a tracker outage is logged, so an operator can see why', async () => {
  const logError = vi.fn();
  const deps = demoDeps();
  (deps.tracker as InMemoryTracker).failNextCall();
  await createApp(deps, { logError }).request('/api/slices');
  expect(logError).toHaveBeenCalledOnce();
});

test('a static directory without index.html is refused when the app is created', () => {
  expect(() => createApp(demoDeps(), { staticDir: '/tmp/rangefinder-does-not-exist' })).toThrow(ConfigError);
  expect(() => createApp(demoDeps(), { staticDir: '/tmp/rangefinder-does-not-exist' })).toThrow(
    /index\.html/,
  );
});

test('with local identity outside demo mode, only loopback Host names are served', async () => {
  const deps = demoDeps();
  const app = createApp({ ...deps, config: { ...deps.config, demo: false } });
  const withHost = (host: string, path = '/api/me') => app.request(path, { headers: { host } });
  for (const host of ['127.0.0.1:4400', 'localhost:4400', 'localhost', '[::1]:4400']) {
    expect((await withHost(host)).status).toBe(200);
  }
  for (const host of [
    'evil.example',
    'evil.example:4400',
    '127.0.0.1.evil.example',
    'localhost.evil.example:4400',
  ]) {
    const res = await withHost(host);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden_host' });
  }
  expect((await withHost('evil.example', '/healthz')).status).toBe(403);
});

test('in demo mode any Host name is served, since the demo may sit behind a container port', async () => {
  const res = await createApp(demoDeps()).request('/api/me', { headers: { host: 'demo.internal:4400' } });
  expect(res.status).toBe(200);
});

test('null identity is 401 on /api but healthz still answers', async () => {
  const app = createApp({ ...demoDeps(), identity: { identify: async () => null } });
  const res = await app.request('/api/slices');
  expect(res.status).toBe(401);
  expect(await res.json()).toEqual({ error: 'unauthenticated' });
  expect((await app.request('/healthz')).status).toBe(200);
});

test('identity receives lower-cased headers', async () => {
  const identify = vi.fn(async () => null);
  await createApp({ ...demoDeps(), identity: { identify } }).request('/api/me', {
    headers: { 'X-Test-Header': 'v' },
  });
  expect(identify.mock.calls[0]?.[0]?.headers['x-test-header']).toBe('v');
});

test('an unexpected error is 500 without details, and is logged', async () => {
  const logError = vi.fn();
  const deps = demoDeps();
  const tracker = {
    ...deps.tracker,
    listSlices: async () => {
      throw new Error('secret detail');
    },
  };
  const res = await createApp({ ...deps, tracker }, { logError }).request('/api/slices');
  expect(res.status).toBe(500);
  const text = await res.text();
  expect(JSON.parse(text)).toEqual({ error: 'internal' });
  expect(text).not.toContain('secret');
  expect(logError).toHaveBeenCalledOnce();
});

test('responses are never cached by intermediaries', async () => {
  const res = await createApp(demoDeps()).request('/api/slices');
  expect(res.headers.get('cache-control')).toBe('no-store');
});

test('with a static directory, pages fall back to index.html and files are served', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-web-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<div id="root"></div>');
  writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)');
  const app = createApp(demoDeps(), { staticDir: dir });
  expect(await (await app.request('/')).text()).toContain('<div id="root">');
  expect(await (await app.request('/slices/CLAIM-1')).text()).toContain('<div id="root">');
  expect(await (await app.request('/assets/app.js')).text()).toContain('console.log(1)');
  expect((await app.request('/api/nope')).status).toBe(404);
});

test('without a static directory, the root path says so plainly', async () => {
  const res = await createApp(demoDeps()).request('/');
  expect(res.status).toBe(404);
});

test('every response carries defensive headers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-web-'));
  writeFileSync(join(dir, 'index.html'), '<div id="root"></div>');
  const app = createApp(demoDeps(), { staticDir: dir });
  for (const path of ['/', '/api/slices', '/healthz']) {
    const res = await app.request(path);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  }
});

test('a missing asset or file is a 404, not the app page', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-web-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<div id="root"></div>');
  writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)');
  const app = createApp(demoDeps(), { staticDir: dir });
  expect((await app.request('/assets/old-build.js')).status).toBe(404);
  expect((await app.request('/favicon.ico')).status).toBe(404);
  // A slice key may contain a dot; that is still a page.
  expect(await (await app.request('/slices/REL-1.2')).text()).toContain('<div id="root">');
});

test('the app page is revalidated and hashed assets are cached for good', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-web-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<div id="root"></div>');
  writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)');
  const app = createApp(demoDeps(), { staticDir: dir });
  expect((await app.request('/')).headers.get('cache-control')).toBe('no-cache');
  expect((await app.request('/slices/CLAIM-1')).headers.get('cache-control')).toBe('no-cache');
  expect((await app.request('/assets/app.js')).headers.get('cache-control')).toBe(
    'public, max-age=31536000, immutable',
  );
});

test("no transport-security header is sent: TLS is the deployment's decision", async () => {
  expect(
    (await createApp(demoDeps()).request('/api/me')).headers.get('strict-transport-security'),
  ).toBeNull();
});

test('a team is a way of looking, not a wall: any slice can be opened by its key', async () => {
  const deps = demoDeps();
  const app = createApp({ ...deps, config: { ...deps.config, defaultTeam: 'sales' } });
  expect((await app.request('/api/slices/CLAIM-1')).status).toBe(200);
  expect((await app.request('/api/slices/QUOTE-2')).status).toBe(200);
  expect((await app.request('/api/slices/CLAIM-1/pull-requests')).status).toBe(200);
});

test('problems the tracker reports travel with the list and with the slice', async () => {
  const deps = demoDeps();
  const problem = {
    code: 'unmapped_status' as const,
    message: '2 slices are hidden: status "In UAT" is not mapped.',
  };
  const tracker = {
    ...deps.tracker,
    listSlices: async () => ({ slices: [], problems: [problem] }),
    getSlice: (key: string) => deps.tracker.getSlice(key),
    getFeature: (key: string) => deps.tracker.getFeature(key),
    listTasks: async () => ({ tasks: [], problems: [problem] }),
    listTasksFor: async () => ({ tasks: [], problems: [problem] }),
  };
  const app = createApp({ ...deps, tracker });
  expect(SlicesResponseSchema.parse(await (await app.request('/api/slices')).json()).problems).toEqual([
    problem,
  ]);
  const detail = SliceDetailResponseSchema.parse(await (await app.request('/api/slices/CLAIM-1')).json());
  expect(detail.problems).toEqual([problem]);
});

test('the same problem reported for several slices is listed once', async () => {
  const deps = demoDeps();
  const problem = {
    code: 'unmapped_status' as const,
    message: 'A task is hidden: status "Odd" is not mapped.',
  };
  const tracker = {
    ...deps.tracker,
    listSlices: (q: { owningTeam?: string }) => deps.tracker.listSlices(q),
    getSlice: (key: string) => deps.tracker.getSlice(key),
    getFeature: (key: string) => deps.tracker.getFeature(key),
    listTasks: async () => ({ tasks: [], problems: [problem] }),
    listTasksFor: async () => ({ tasks: [], problems: [problem] }),
  };
  const body = SlicesResponseSchema.parse(
    await (await createApp({ ...deps, tracker }).request('/api/slices')).json(),
  );
  expect(body.problems).toEqual([problem]);
});

test('the board summary is served when the module is on', async () => {
  const deps = demoDeps();
  const app = createApp({
    ...deps,
    config: { ...deps.config, modules: { ...deps.config.modules, boardSummary: true } },
  });
  const res = await app.request('/api/board');
  expect(res.status).toBe(200);
  const body = BoardResponseSchema.parse(await res.json());
  // The slice board has no In review or Handover: a slice there is In build or In testing.
  expect(body.summary.columns.map((c) => c.stage)).toEqual(['ready', 'in-build', 'in-testing']);
  expect(body.summary.headline.length).toBeGreaterThan(10);
  expect(body.problems).toEqual([]);
});

test('the board summary is not there when the module is off', async () => {
  const deps = demoDeps();
  const app = createApp({
    ...deps,
    config: { ...deps.config, modules: { ...deps.config.modules, boardSummary: false } },
  });
  const res = await app.request('/api/board');
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ error: 'not_found' });
});

test('the board uses the configured clock, team and limits', async () => {
  // The sample is dated from the same fixed day the board is read on, never from the real clock.
  const boardNow = new Date('2026-11-30T00:00:00.000Z');
  const deps = compose(loadConfig(DEMO), {}, { clock: { now: () => boardNow } });
  const config = {
    ...deps.config,
    defaultTeam: 'claims',
    modules: { ...deps.config.modules, boardSummary: true },
    board: {
      ...deps.config.board,
      staleAfterDays: 1,
      // One task in build for the team, and the sample's urgent defect: defects count as the board counts them.
      limits: { ...deps.config.board.limits, 'in-build': 2 },
    },
  };
  const app = createApp({ ...deps, config, clock: { now: () => boardNow } });
  const body = BoardResponseSchema.parse(await (await app.request('/api/board')).json());
  expect(body.summary.asOf).toBe('2026-11-30T00:00:00.000Z');
  expect(body.summary.stuck.map((s) => s.key)).toContain('CLAIM-1');
  expect(body.summary.stuck.every((s) => s.key.startsWith('CLAIM'))).toBe(true);
  expect(body.summary.columns.find((c) => c.stage === 'in-build')).toMatchObject({ state: 'at', defects: 1 });
});

test("the board summary says which limits are the book's suggestions; one the team set is not called that", async () => {
  const deps = demoDeps();
  const suggested = async (config: typeof deps.config) => {
    const app = createApp({
      ...deps,
      config: { ...config, modules: { ...config.modules, boardSummary: true } },
    });
    const body = BoardResponseSchema.parse(await (await app.request('/api/board')).json());
    return body.summary.columns.filter((c) => c.limitSuggested === true).map((c) => c.stage);
  };
  // The demo config sets no limits.
  expect((await suggested(deps.config)).sort()).toEqual(['in-testing', 'ready']);
  const set = RangefinderConfigSchema.parse({
    ...deps.config,
    board: { limits: { ready: 6, 'in-build': 2 } },
  });
  expect(await suggested(set)).toEqual(['in-testing']);
});

// --- pull requests for a slice ---

const pullsOf = async (deps: Deps, key: string) =>
  createApp(deps, quiet).request(`/api/slices/${key}/pull-requests`);

test('a slice lists the pull requests that mention it or its tasks, without their text', async () => {
  const res = await pullsOf(demoDeps(), 'CLAIM-1');
  expect(res.status).toBe(200);
  const body = SlicePullRequestsResponseSchema.parse(await res.json());
  expect(body.configured).toBe(true);
  const service = body.pullRequests.filter((p) => p.repo === 'insurer/claims-service');
  expect(service.map((p) => p.number)).toEqual([41, 42, 44]);
  expect(service[0]).toMatchObject({ state: 'merged', mentions: ['CLAIM-11'] });
  expect(service[1]).toMatchObject({ state: 'open', mentions: ['CLAIM-12'] });
  expect(JSON.stringify(body)).not.toContain('claims team queue');
});

test('with no source control configured the answer says so and is empty', async () => {
  const config = loadConfig(DEMO);
  const deps = compose({ ...config, sourceControl: { kind: 'none' } });
  const body = SlicePullRequestsResponseSchema.parse(await (await pullsOf(deps, 'CLAIM-1')).json());
  expect(body).toEqual({ configured: false, pullRequests: [], notes: [], reviewTotals: null });
});

test('pull requests of an unknown slice are a 404', async () => {
  expect((await pullsOf(demoDeps(), 'NOPE-1')).status).toBe(404);
});

test('a source control outage is a 502 that names source control, and the slice itself still loads', async () => {
  const deps = demoDeps();
  (deps.sourceControl as InMemorySourceControl).failNextCall();
  const res = await pullsOf(deps, 'CLAIM-1');
  expect(res.status).toBe(502);
  expect(await res.json()).toEqual({ error: 'source-control_unavailable' });
  expect((await createApp(deps, quiet).request('/api/slices/CLAIM-1')).status).toBe(200);
});

test('a repo that source control may not see is named in a note, not silently skipped', async () => {
  const deps = demoDeps();
  const real = deps.sourceControl as InMemorySourceControl;
  deps.sourceControl = Object.assign(Object.create(real), {
    // The stand-in keeps its state in private fields, so what is not replaced is bound to the real one.
    listIssueComments: real.listIssueComments.bind(real),
    findPullRequests: async (repo: string, query: { mentions: readonly string[] }) =>
      repo === 'insurer/ios-app' ? null : real.findPullRequests(repo, query),
  });
  const body = SlicePullRequestsResponseSchema.parse(await (await pullsOf(deps, 'CLAIM-1')).json());
  expect(body.notes.join(' ')).toContain('insurer/ios-app');
});

test('a pull request address that is not https is not passed on as a link', async () => {
  const deps = demoDeps();
  const real = deps.sourceControl as InMemorySourceControl;
  deps.sourceControl = Object.assign(Object.create(real), {
    // The stand-in keeps its state in private fields, so what is not replaced is bound to the real one.
    listIssueComments: real.listIssueComments.bind(real),
    findPullRequests: async (repo: string, query: { mentions: readonly string[] }) => {
      const found = await real.findPullRequests(repo, query);
      for (const m of found?.matches ?? []) m.pullRequest.url = 'javascript:alert(1)';
      return found;
    },
  });
  const body = SlicePullRequestsResponseSchema.parse(await (await pullsOf(deps, 'CLAIM-1')).json());
  expect(body.pullRequests.length).toBeGreaterThan(0);
  expect(body.pullRequests.every((p) => p.url === null)).toBe(true);
});

// --- choosing a team ---

const keysOf = async (app: ReturnType<typeof createApp>, query: string) =>
  SlicesResponseSchema.parse(await (await app.request(`/api/slices${query}`)).json()).slices.map(
    (s) => s.key,
  );

test('the teams that have slices in flight are listed, with the default', async () => {
  const deps = demoDeps();
  const app = createApp({ ...deps, config: { ...deps.config, defaultTeam: 'sales' } }, quiet);
  const res = await app.request('/api/teams');
  expect(res.status).toBe(200);
  expect(TeamsResponseSchema.parse(await res.json())).toEqual({
    teams: ['claims', 'sales'],
    defaultTeam: 'sales',
  });
});

test('?team= shows that team, whatever the default; ?team=* shows every team', async () => {
  const deps = demoDeps();
  const app = createApp({ ...deps, config: { ...deps.config, defaultTeam: 'sales' } }, quiet);
  const everything = await keysOf(createApp(deps, quiet), '');
  expect(await keysOf(app, '')).toEqual([
    'QUOTE-5',
    'QUOTE-3',
    'QUOTE-4',
    'QUOTE-2',
    'RENEW-1',
    'ADDON-1',
    'ADDON-2',
    'RENEW-3',
    'END-1',
    'END-2',
    'RENEW-4',
    'OPS-7',
    'RENEW-2',
  ]);
  expect(await keysOf(app, '?team=sales')).toEqual([
    'QUOTE-5',
    'QUOTE-3',
    'QUOTE-4',
    'QUOTE-2',
    'RENEW-1',
    'ADDON-1',
    'ADDON-2',
    'RENEW-3',
    'END-1',
    'END-2',
    'RENEW-4',
    'OPS-7',
    'RENEW-2',
  ]);
  const claims = await keysOf(app, '?team=claims');
  expect(claims.length).toBeGreaterThan(0);
  expect(claims).not.toContain('QUOTE-2');
  expect(await keysOf(app, '?team=*')).toEqual(everything);
  // An unknown team still sees what no team owns, never another team's.
  expect(await keysOf(app, '?team=nobody')).toEqual(['OPS-7']);
});

test('the board is for the team asked for', async () => {
  const demo = demoDeps();
  // The task view, where every defect has a column the walk counts in.
  const deps = {
    ...demo,
    config: { ...demo.config, board: { ...demo.config.board, countBy: 'task' as const } },
  };
  const app = createApp(deps, quiet);
  const count = async (query: string) => {
    const body = BoardResponseSchema.parse(await (await app.request(`/api/board${query}`)).json());
    return {
      counted: body.summary.columns.reduce((sum, column) => sum + column.count, 0),
      unrouted: body.summary.columns.reduce((sum, column) => sum + (column.defectsNotCounted ?? 0), 0),
    };
  };
  const all = await count('');
  const claims = await count('?team=claims');
  const sales = await count('?team=sales');
  expect(claims.counted).toBeGreaterThan(0);
  // A defect no team owns is shown to each team and counted against neither: only all teams count it.
  expect(claims.unrouted).toBe(1);
  expect(sales.unrouted).toBe(1);
  expect(all.unrouted).toBe(0);
  expect(claims.counted + sales.counted + claims.unrouted).toBe(all.counted);
});

test('a team name that could not be one is refused, not searched for', async () => {
  const app = createApp(demoDeps(), quiet);
  for (const bad of ['', 'x'.repeat(201), 'a%0Ab']) {
    const res = await app.request(`/api/slices?team=${bad}`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'bad_team' });
  }
  expect((await app.request('/api/board?team=')).status).toBe(400);
});

// --- the board against the evidence ---

const boardOf = async (deps: Deps) =>
  BoardResponseSchema.parse(await (await createApp(deps, quiet).request('/api/board?team=*')).json());

/** The sample source control, with some pull requests' states changed and every search counted. */
function withStates(states: Record<string, 'open' | 'closed' | 'merged'>) {
  const deps = demoDeps();
  const real = deps.sourceControl as InMemorySourceControl;
  const searched: string[] = [];
  deps.sourceControl = Object.assign(Object.create(real), {
    // The stand-in keeps its state in private fields, so what is not replaced is bound to the real one.
    listIssueComments: real.listIssueComments.bind(real),
    findPullRequests: async (repo: string, query: { mentions: readonly string[] }) => {
      searched.push(repo);
      const found = await real.findPullRequests(repo, query);
      for (const match of found?.matches ?? []) {
        const state = states[`${match.pullRequest.repo}#${match.pullRequest.number}`];
        if (state) match.pullRequest.state = state;
      }
      return found;
    },
  });
  return { deps, searched };
}

test('the board says what is blocked, and that nothing disagrees when it looked and found nothing', async () => {
  const board = await boardOf(demoDeps());
  expect(board.summary.blocked.map((b) => b.key)).toContain('CLAIM-1');
  expect(board.summary.statusDisagrees).toEqual([]);
});

test('a task still in review whose pull requests are all merged is pointed out', async () => {
  const { deps, searched } = withStates({ 'insurer/ios-app#17': 'merged' });
  const board = await boardOf(deps);
  expect(board.summary.statusDisagrees).toEqual([
    expect.objectContaining({
      taskKey: 'CLAIM-13',
      sliceKey: 'CLAIM-1',
      stage: 'in-review',
      pullRequests: [{ repo: 'insurer/ios-app', number: 17 }],
    }),
  ]);
  // Only the repos of tasks that could disagree are searched: nothing for a task already past review.
  expect([...searched].sort()).toEqual(['insurer/android-app', 'insurer/ios-app']);
});

test('one pull request still open means the work may not be finished: no disagreement', async () => {
  const deps = demoDeps();
  const real = deps.sourceControl as InMemorySourceControl;
  deps.sourceControl = Object.assign(Object.create(real), {
    // The stand-in keeps its state in private fields, so what is not replaced is bound to the real one.
    listIssueComments: real.listIssueComments.bind(real),
    findPullRequests: async (repo: string, query: { mentions: readonly string[] }) => {
      const found = await real.findPullRequests(repo, query);
      const first = found?.matches[0];
      if (found && first && repo === 'insurer/ios-app') {
        first.pullRequest.state = 'merged';
        found.matches.push({
          ...first,
          pullRequest: { ...first.pullRequest, number: 18, state: 'open' },
        });
      }
      return found;
    },
  });
  expect((await boardOf(deps)).summary.statusDisagrees).toEqual([]);
});

test('with no source control, the board says nothing about evidence it never looked at', async () => {
  const deps = demoDeps();
  deps.sourceControl = null;
  const board = await boardOf(deps);
  expect(board.summary.statusDisagrees).toBeUndefined();
  expect(board.problems).toEqual([]);
});

test('source control being down costs the evidence, not the board, and the board says so', async () => {
  const deps = demoDeps();
  (deps.sourceControl as InMemorySourceControl).failNextCall();
  const res = await createApp(deps, quiet).request('/api/board?team=*');
  expect(res.status).toBe(200);
  const board = BoardResponseSchema.parse(await res.json());
  expect(board.summary.statusDisagrees).toBeUndefined();
  expect(board.summary.blocked.length).toBeGreaterThan(0);
  expect(board.problems).toEqual([
    { code: 'evidence_unavailable', message: expect.stringMatching(/source control could not be reached/i) },
  ]);
});

test('a repo with more pull requests than were searched is not judged: an older open one could be out of sight', async () => {
  const deps = demoDeps();
  const real = deps.sourceControl as InMemorySourceControl;
  deps.sourceControl = Object.assign(Object.create(real), {
    // The stand-in keeps its state in private fields, so what is not replaced is bound to the real one.
    listIssueComments: real.listIssueComments.bind(real),
    findPullRequests: async (repo: string, query: { mentions: readonly string[] }) => {
      const found = await real.findPullRequests(repo, query);
      if (found && repo === 'insurer/ios-app') {
        for (const match of found.matches) match.pullRequest.state = 'merged';
        found.truncated = true;
      }
      return found;
    },
  });
  const board = await boardOf(deps);
  expect(board.summary.statusDisagrees).toEqual([]);
  expect(board.problems.map((p) => p.message).join(' ')).toMatch(
    /insurer\/ios-app.*more pull requests than were searched/,
  );
});

test('a repo source control may not read is named, not silently passed over', async () => {
  const deps = demoDeps();
  const real = deps.sourceControl as InMemorySourceControl;
  deps.sourceControl = Object.assign(Object.create(real), {
    // The stand-in keeps its state in private fields, so what is not replaced is bound to the real one.
    listIssueComments: real.listIssueComments.bind(real),
    findPullRequests: async (repo: string, query: { mentions: readonly string[] }) =>
      repo === 'insurer/ios-app' ? null : real.findPullRequests(repo, query),
  });
  const board = await boardOf(deps);
  expect(board.problems).toEqual([
    {
      code: 'evidence_unavailable',
      message: expect.stringMatching(/insurer\/ios-app is not a repo Rangefinder is set up to read/),
    },
  ]);
});

test('a scope clause the tracker refuses is said as such, not as the tracker being down', async () => {
  const deps = demoDeps();
  deps.tracker = new Proxy(deps.tracker, {
    get(target, name) {
      if (name === 'listSlices') {
        return async () => {
          throw new PortUnavailableError(
            'tracker',
            new Error('The clause in tracker.scope.jql is the likely cause: Jira answered 400'),
          );
        };
      }
      const value = Reflect.get(target, name, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const res = await createApp(deps, { logError: () => undefined }).request('/api/slices');
  expect(res.status).toBe(502);
  expect(await res.json()).toEqual({ error: 'tracker_scope_rejected' });
});
