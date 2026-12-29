import { InMemoryTracker, sampleData } from '@rangefinder-dev/adapter-memory';
import { composeLive, type RangefinderConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { PortUnavailableError, type Tracker } from '@rangefinder-dev/ports';
import { openMemoryStore, type Store } from '@rangefinder-dev/store';
import { describe, expect, test } from 'vitest';
import { createApp } from './app.js';
import { configShape, ErrorJournal, MAX_ERRORS_PER_BACKEND, redactor } from './diagnostics.js';

/*
 * The diagnostics bundle: for pasting into a chat when something differs from the fakes. It must
 * prove it holds no secret and no address, whatever the services said or the config held.
 */

const TOKEN = 'jira-tok-SECRET-0123456789';
const EMAIL = 'robot.account@tenant-corp.example';
const GH = 'ghp_SECRETgithubTOKEN0123456789';
const CONF = 'conf-tok-SECRET-abcdef';
const HOOK = 'https://hooks.tenant-corp.example/services/T0/B0/secretpath';
const ENV = {
  JIRA_EMAIL: EMAIL,
  JIRA_TOKEN: TOKEN,
  GH_TOKEN: GH,
  CE: 'conf.bot@tenant-corp.example',
  CT: CONF,
  HOOK_URL: HOOK,
};
const HOSTS = [
  'jira.tenant-corp.example',
  'api.github.tenant-corp.example',
  'wiki.tenant-corp.example',
  'login.tenant-corp.example',
  'hooks.tenant-corp.example',
  'tenant-corp',
];

const file = (): RangefinderConfig =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true, specify: true },
    tracker: {
      kind: 'jira',
      baseUrl: 'https://jira.tenant-corp.example',
      projectKey: 'SECRETPROJ',
      auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
      statusMap: { 'Tenant Private Status': 'in-build' },
    },
    sourceControl: {
      kind: 'github',
      tokenEnv: 'GH_TOKEN',
      apiUrl: 'https://api.github.tenant-corp.example',
      repos: ['tenant-corp/secret-repo'],
    },
    documents: {
      kind: 'confluence',
      baseUrl: 'https://wiki.tenant-corp.example',
      emailEnv: 'CE',
      tokenEnv: 'CT',
      allowedSpaces: ['PRIVSPACE'],
    },
    notifier: { kind: 'webhook', urlEnv: 'HOOK_URL' },
    identity: {
      kind: 'trusted-proxy',
      header: 'x-proxy-assertion',
      jwksUrl: 'https://login.tenant-corp.example/keys',
      issuer: 'https://login.tenant-corp.example',
      audience: 'rangefinder',
    },
    admins: ['ada.admin@example.com'],
  });

const ADMIN = 'ada.admin@example.com';
const down = (cause: string) => new PortUnavailableError('tracker', new Error(cause));

function failingTracker(cause: string): Tracker {
  return new Proxy(new InMemoryTracker(sampleData()), {
    get(target, property) {
      if (property === 'listSlices' || property === 'getSlice')
        return async () => Promise.reject(down(cause));
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function harness(
  over: { journal?: ErrorJournal; cause?: string; store?: Store; config?: RangefinderConfig } = {},
) {
  const config = over.config ?? file();
  const live = composeLive(config, ENV, { store: over.store ?? null });
  const identity = {
    identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
      const email = headers['x-test-email'];
      return email ? { id: email, name: email, email, emailVerified: true } : null;
    },
  };
  const tracker = failingTracker(
    over.cause ??
      `Jira answered 500 at https://jira.tenant-corp.example/rest/api/3/search for ${EMAIL} with ${TOKEN}`,
  );
  // The app reads its tracker from the live deps: the failing one is put in there, and nothing reaches a network.
  const wired = new Proxy(live, {
    get(target, property) {
      if (property === 'deps') return () => ({ ...target.deps(), identity, tracker });
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const app = createApp(
    { ...live.deps(), identity, tracker },
    {
      live: wired,
      logError: () => undefined,
      version: '9.9.9-test',
      ...(over.journal ? { errorJournal: over.journal } : {}),
      check: {
        env: ENV,
        sectionTimeoutMs: 2000,
        // Nothing here reaches a network: every integration is a stub that fails or says little.
        parts: (parts) => ({
          ...parts,
          tracker: () => ({ tracker, trackerWriter: null }),
          sourceControl: () => {
            throw down('x');
          },
          documents: () => null,
          notifier: () => null,
        }),
      },
    },
  );
  return {
    get: async (email: string | null, path: string) => {
      const res = await app.request(path, { headers: email ? { 'x-test-email': email } : {} });
      const text = await res.text();
      return { status: res.status, text, headers: res.headers };
    },
  };
}

function expectClean(text: string): void {
  for (const secret of [
    TOKEN,
    GH,
    CONF,
    HOOK,
    EMAIL,
    ENV.CE,
    Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64'),
    ...HOSTS,
    'secretpath',
    'Tenant Private Status',
  ]) {
    expect(text, secret).not.toContain(secret);
  }
}

describe('GET /api/diagnostics', () => {
  test('is for admins only', async () => {
    const { get } = harness();
    expect((await get(null, '/api/diagnostics')).status).toBe(401);
    expect((await get('someone.else@example.com', '/api/diagnostics')).status).toBe(403);
    expect((await get(ADMIN, '/api/diagnostics')).status).toBe(200);
  });

  test('is a download, never cached', async () => {
    const { get } = harness();
    const got = await get(ADMIN, '/api/diagnostics');
    expect(got.headers.get('content-disposition')).toMatch(
      /attachment; filename="rangefinder-diagnostics\.json"/,
    );
    expect(got.headers.get('cache-control')).toBe('no-store');
  });

  test('holds versions, the config shape, the check and recent errors', async () => {
    const { get } = harness();
    // A failing read first, so there is an error to report.
    expect((await get(ADMIN, '/api/slices')).status).toBe(502);
    const body = JSON.parse((await get(ADMIN, '/api/diagnostics')).text);
    expect(body.diagnosticsVersion).toBe(1);
    expect(body.versions.rangefinder).toBe('9.9.9-test');
    expect(body.versions.node).toMatch(/^v\d+/);
    expect(body.config.tracker.kind).toBe('jira');
    expect(body.config.tracker.auth.tokenEnv).toBe('JIRA_TOKEN');
    expect(body.config.tracker.baseUrl).toBe('<address>');
    expect(body.config.tracker.projectKey).toBe('<text>');
    expect(body.check.sections.map((s: { name: string }) => s.name)).toContain('tracker');
    expect(body.recentErrors.tracker.length).toBeGreaterThan(0);
    expect(body.recentErrors.tracker[0].message).toContain('<tracker.baseUrl>');
  });

  test('holds no secret, no address, no email and no status name, anywhere', async () => {
    const { get } = harness();
    await get(ADMIN, '/api/slices');
    await get(ADMIN, '/api/board');
    const got = await get(ADMIN, '/api/diagnostics');
    expectClean(got.text);
    // And the same of the plain check it is built on.
    expectClean((await get(ADMIN, '/api/check')).text.replace(/https:\/\/[a-z.-]+tenant-corp\.example/g, ''));
  });

  test('is not made worse by an error that quotes a secret in every form', async () => {
    const cause = `Jira said Basic ${Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64')} and Bearer ${GH} and ${HOOK} at 10.1.2.3`;
    const { get } = harness({ cause });
    await get(ADMIN, '/api/slices');
    const got = await get(ADMIN, '/api/diagnostics');
    expectClean(got.text);
    expect(got.text).not.toContain('10.1.2.3');
  });
});

describe('the error journal', () => {
  test('keeps the last few per backend, oldest dropped, and names only the cause', () => {
    const journal = new ErrorJournal(() => Date.UTC(2026, 0, 2, 3, 4, 5));
    for (let i = 0; i < MAX_ERRORS_PER_BACKEND + 4; i += 1) {
      journal.record(new PortUnavailableError('tracker', new Error(`cause ${i}`)));
    }
    journal.record(new PortUnavailableError('documents', new Error('docs down')));
    journal.record(new TypeError(`cannot read ${TOKEN}`));
    const recent = journal.recent();
    expect(recent.tracker).toHaveLength(MAX_ERRORS_PER_BACKEND);
    expect(recent.tracker?.[0]?.message).toBe('cause 4');
    expect(recent.tracker?.[0]?.at).toBe('2026-01-02T03:04:05Z');
    expect(recent.documents?.[0]?.message).toBe('docs down');
    // An error that is not an outage says its kind and nothing it holds.
    expect(recent.other?.[0]?.message).toBe('an unexpected TypeError was raised');
    expect(JSON.stringify(recent)).not.toContain(TOKEN);
  });

  test("is each app's own: one tenant never sees another's errors", async () => {
    const a = new ErrorJournal();
    const b = new ErrorJournal();
    const one = harness({ journal: a });
    harness({ journal: b });
    await one.get(ADMIN, '/api/slices');
    expect(a.recent().tracker?.length).toBeGreaterThan(0);
    expect(b.recent()).toEqual({});
  });
});

describe('the error journal in the store', () => {
  const open = () => openMemoryStore({ key: null, schemas: new Map() });
  const DAY = 86_400_000;
  const T0 = Date.UTC(2026, 5, 1, 12, 0, 0);

  test('survives a restart: a new app over the same store still reports the last errors', async () => {
    const store = open();
    const before = harness({ store });
    expect((await before.get(ADMIN, '/api/slices')).status).toBe(502);
    // A restart: nothing is held in memory, only the store is the same.
    const after = harness({ store });
    const body = JSON.parse((await after.get(ADMIN, '/api/diagnostics')).text);
    expect(body.recentErrors.tracker.length).toBeGreaterThan(0);
    expectClean(JSON.stringify(body));
  });

  test('what is written is already free of secrets, addresses and emails', async () => {
    const store = open();
    const cause = `Jira said Basic ${Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64')} and Bearer ${GH} and ${HOOK} at 10.1.2.3 for ${EMAIL} on jira.tenant-corp.example`;
    const { get } = harness({ store, cause });
    await get(ADMIN, '/api/slices');
    const held = JSON.stringify(store.journal.list('2000-01-01T00:00:00Z'));
    expect(held).toContain('tracker');
    expectClean(held);
    expect(held).not.toContain('10.1.2.3');
  });

  test('is each store its own: a second tenant over its own store sees none of the first', async () => {
    const one = harness({ store: open() });
    const other = harness({ store: open() });
    await one.get(ADMIN, '/api/slices');
    const body = JSON.parse((await other.get(ADMIN, '/api/diagnostics')).text);
    expect(body.recentErrors).toEqual({});
  });

  test('is bounded: the newest few per backend, as in memory', () => {
    const store = open();
    const journal = new ErrorJournal(() => T0, {
      store: store.journal,
      clean: (t) => t,
      retentionDays: () => 14,
    });
    for (let i = 0; i < MAX_ERRORS_PER_BACKEND + 5; i += 1) journal.record(down(`cause ${i}`));
    const recent = journal.recent();
    expect(recent.tracker).toHaveLength(MAX_ERRORS_PER_BACKEND);
    expect(recent.tracker?.[0]?.message).toBe('cause 5');
    expect(store.journal.list('2000-01-01T00:00:00Z')).toHaveLength(MAX_ERRORS_PER_BACKEND);
  });

  test('is bounded in age: what is older than the retention is not reported, and goes when another is kept', () => {
    const store = open();
    let now = T0;
    const days = { value: 14 };
    const journal = new ErrorJournal(() => now, {
      store: store.journal,
      clean: (t) => t,
      retentionDays: () => days.value,
    });
    journal.record(down('old'));
    now = T0 + 10 * DAY;
    expect(journal.recent().tracker?.map((one) => one.message)).toEqual(['old']);
    // The setting is read each time: a shorter retention hides it at once.
    days.value = 7;
    expect(journal.recent()).toEqual({});
    days.value = 14;
    now = T0 + 20 * DAY;
    expect(journal.recent()).toEqual({});
    journal.record(down('new'));
    expect(store.journal.list('2000-01-01T00:00:00Z').map((one) => one.message)).toEqual(['new']);
  });

  test('a store that fails costs only the persistence: recording does not throw and memory answers', () => {
    const broken = {
      add: () => {
        throw new Error(`disk on fire ${TOKEN}`);
      },
      list: () => {
        throw new Error('disk on fire');
      },
    };
    const journal = new ErrorJournal(() => T0, { store: broken, clean: (t) => t, retentionDays: () => 14 });
    expect(() => journal.record(down('still heard'))).not.toThrow();
    expect(journal.recent().tracker?.[0]?.message).toBe('still heard');
  });

  test('uses diagnostics.retentionDays from the config', async () => {
    const store = open();
    store.journal.add(
      { backend: 'tracker', at: '2020-01-01T00:00:00Z', message: 'ancient' },
      { notBefore: '2000-01-01T00:00:00Z', perBackend: 10, backends: 12 },
    );
    const { get } = harness({
      store,
      config: RangefinderConfigSchema.parse({ ...file(), diagnostics: { retentionDays: 90 } }),
    });
    const body = JSON.parse((await get(ADMIN, '/api/diagnostics')).text);
    // Far older than ninety days, whatever the clock: not reported.
    expect(body.recentErrors.tracker).toBeUndefined();
  });
});

describe('redactor', () => {
  const redact = redactor(file(), ENV);
  test.each([
    [`failed for ${TOKEN}`, TOKEN],
    ['at https://jira.tenant-corp.example/rest/api', 'tenant-corp'],
    ['host jira.tenant-corp.example refused', 'tenant-corp'],
    ['sent to someone@tenant-corp.example', 'someone@'],
    ['from 192.168.10.20 port 443', '192.168'],
    ['Authorization: Bearer abcdefghijklmnop', 'abcdefghijklmnop'],
    ['token ghp_abcdefghijklmnop1234', 'abcdefghijklmnop'],
  ])('%s', (text, gone) => {
    expect(redact(text)).not.toContain(gone);
  });

  test('names the setting that holds an address', () => {
    expect(redact('GET https://jira.tenant-corp.example failed')).toBe('GET <tracker.baseUrl> failed');
    expect(redact('wiki.tenant-corp.example')).toBe('<host of documents.baseUrl>');
  });
});

describe('configShape', () => {
  test('keeps flags, numbers, variable names and fixed words, and nothing else', () => {
    const shape = configShape(JSON.parse(JSON.stringify(file()))) as Record<
      string,
      Record<string, Record<string, unknown>>
    >;
    expect(shape.modules.boardSummary).toBe(true);
    expect(shape.tracker.kind).toBe('jira');
    expect(shape.tracker.auth).toEqual({ emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' });
    expect(shape.notifier.urlEnv).toBe('HOOK_URL');
    expect(shape.identity.jwksUrl).toBe('<address>');
    expect(shape.tracker.statusMap['<other keys>']).toBe(1);
    expectClean(JSON.stringify(shape));
    expect(JSON.stringify(shape)).not.toContain('SECRETPROJ');
    expect(JSON.stringify(shape)).not.toContain('secret-repo');
  });

  test('a text that is a long list is cut, and a value that is not text is "<text>"', () => {
    expect(configShape(Array.from({ length: 30 }, (_, i) => i))).toHaveLength(11);
    expect(configShape(Symbol('x'))).toBe('<text>');
    expect(configShape(null)).toBeNull();
  });
});
