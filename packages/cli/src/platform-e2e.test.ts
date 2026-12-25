// An end-to-end check of a multi-tenant deployment: a platform file with one listed tenant, two
// tenants made through the platform admin API, a real listening server (the same wiring as
// "rangefinder serve --platform"), sign-in by signed assertions from a fake proxy, and a fake Jira,
// GitHub and chat for each tenant. After every step, nothing of one tenant is found in what
// another tenant, or the platform admin, can read.
//
// Only fakes are used: no real Jira, GitHub, identity provider, proxy or certificate. See
// docs/multi-tenant-quickstart.md for the same flow run by hand with the built command line.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type SourceControlSeed, sampleSourceControl } from '@rangefinder-dev/adapter-memory';
import { type RunningServer, startServer } from '@rangefinder-dev/server';
import { newKey } from '@rangefinder-dev/store';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { fakeGitHub, PERSON_TOKEN, TOKEN } from '../../adapter-github/src/test-support/fake-github.js';
import { fakeProxy } from '../../adapter-identity-proxy/src/test-support/fake-proxy.js';
import { fakeJira, STAGE_TO_STATUS, TEAM_FIELD } from '../../adapter-jira/src/test-support/fake-jira.js';
import { openPlatform, platformServing } from './tenants-command.js';

const NOW = Date.parse('2026-11-23T00:00:00.000Z');
const ADMIN_HOST = 'platform.rf.example';
const LIMITS = { ready: 7, 'in-build': 4, 'in-review': null, handover: null, 'in-testing': 3 };

const slice = (key: string, title: string) => ({
  key,
  title,
  stage: 'ready' as const,
  featureKey: null,
  owningTeam: 'claims',
  intent: '',
  examples: [],
  blockers: [],
  updatedAt: '2026-11-20T10:00:00.000Z',
});

function githubSeed(owner: string, repo: string): SourceControlSeed {
  const seed = sampleSourceControl();
  const template = seed.repos[0];
  if (!template) throw new Error('no repo');
  return { ...seed, repos: [{ ...template, repo: `${owner}/${repo}`, pullRequests: [] }] };
}

/** What one tenant has behind it. Every name in it says whose it is, so a leak can be searched for. */
interface World {
  id: string;
  host: string;
  admin: string;
  member: string;
  secret: string;
  jira: ReturnType<typeof fakeJira> | null;
  github: ReturnType<typeof fakeGitHub> | null;
  token: string;
  chat: string[];
  /** Words that appear in this tenant's own work, and so must appear nowhere else. */
  marks: string[];
}

const proxy = fakeProxy();
const env: Record<string, string> = {};
const tenantEnv = (id: string) => ({
  [`${id.toUpperCase()}_JIRA_EMAIL`]: `bot@${id}.example`,
  [`${id.toUpperCase()}_JIRA_TOKEN`]: `jira-token-${id}`,
  [`${id.toUpperCase()}_GITHUB_TOKEN`]: id === 'acme' ? TOKEN : PERSON_TOKEN,
});

function world(id: string, keys: string[], tracked = true): World {
  return {
    id,
    host: `${id}.rf.example`,
    admin: `admin@${id}.example`,
    member: `member@${id}.example`,
    secret: `secret-value-of-${id}`,
    jira: tracked
      ? fakeJira(
          {
            features: [],
            slices: keys.map((key) => slice(key, `Slice of ${id}: ${key}`)),
            tasks: [],
          } as never,
          { pageSize: 100, now: () => NOW },
        )
      : null,
    github: tracked ? fakeGitHub(githubSeed(`${id}-org`, `${id}-repo`)) : null,
    token: id === 'acme' ? TOKEN : PERSON_TOKEN,
    chat: [],
    marks: [
      `Slice of ${id}`,
      `${id}-org`,
      `${id}-repo`,
      `@${id}.example`,
      `secret-value-of-${id}`,
      `jira-token-${id}`,
    ],
  };
}

const acme = world('acme', ['CLAIM-1', 'CLAIM-2']);
const globex = world('globex', ['CLAIM-1', 'CLAIM-9']);
const initech = world('initech', [], false);
const worlds = [acme, globex, initech];

const tracker = (id: string) => ({
  kind: 'jira',
  baseUrl: `https://${id}.atlassian.net`,
  projectKey: 'CLAIM',
  auth: { emailEnv: `${id.toUpperCase()}_JIRA_EMAIL`, tokenEnv: `${id.toUpperCase()}_JIRA_TOKEN` },
  statusMap: Object.fromEntries(Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage])),
  owningTeamField: TEAM_FIELD,
});
const sourceControl = (id: string) => ({
  kind: 'github',
  tokenEnv: `${id.toUpperCase()}_GITHUB_TOKEN`,
  repos: [`${id}-org/${id}-repo`],
});
const identityOf = (id: string) => ({
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  ...proxy.settings(id),
});

/** Every outside call of every tenant goes here, to that tenant's own fake. */
async function outside(input: unknown, init?: RequestInit): Promise<Response> {
  const url = new URL(
    typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url,
  );
  const keys = await proxy.respond(url.href.split('?')[0] ?? '');
  if (keys) return keys;
  const auth = new Headers(init?.headers).get('authorization');
  for (const w of worlds) {
    if (w.jira && url.host === `${w.id}.atlassian.net`) {
      return w.jira.fetch(`https://example.atlassian.net${url.pathname}${url.search}`, init);
    }
    if (w.github && url.origin === 'https://api.github.com' && auth === `Bearer ${w.token}`) {
      return w.github.fetch(url.href, init);
    }
    if (url.host === `chat.${w.id}.example`) {
      w.chat.push(String(init?.body ?? ''));
      return new Response('ok');
    }
  }
  throw new Error(`a call that no tenant should make: ${url.origin}`);
}

interface Answer {
  status: number;
  text: string;
  json: Record<string, unknown> & { error?: string };
}

/** A real request to the listening server, with the Host header chosen. */
function call(
  base: string,
  host: string,
  method: string,
  path: string,
  who: string | null,
  body?: unknown,
): Promise<Answer> {
  const target = new URL(base);
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { host };
    if (who) headers['x-proxy-assertion'] = who;
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (payload !== undefined) headers['content-type'] = 'application/json';
    const req = request({ host: target.hostname, port: target.port, path, method, headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => {
        text += chunk;
      });
      res.on('end', () => {
        let json: Answer['json'] = {};
        try {
          json = JSON.parse(text);
        } catch {
          // Not JSON: the text is still there to look at.
        }
        resolve({ status: res.statusCode ?? 0, text, json });
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
}

describe('a multi-tenant deployment, end to end', () => {
  let dir: string;
  let server: RunningServer;
  const logged: string[] = [];
  const tokens = new Map<string, string>();
  /** The tenants that exist and are not suspended, so that can be read. */
  const active = new Set<string>(['acme']);

  /** Signs a person in at a provider (as that tenant's proxy would) and remembers the assertion. */
  async function signIn(name: string, email: string): Promise<string> {
    const key = `${name}/${email}`;
    if (!tokens.has(key)) tokens.set(key, await proxy.assert(name, email));
    return tokens.get(key) as string;
  }
  const at = (w: World, method: string, path: string, who: string | null, body?: unknown) =>
    call(server.url, w.host, method, path, who, body);
  const asAdmin = async (w: World, method: string, path: string, body?: unknown) =>
    at(w, method, path, await signIn(w.id, w.admin), body);
  const onPlatform = async (method: string, path: string, body?: unknown, email = 'pat@platform.example') =>
    call(server.url, ADMIN_HOST, method, path, await signIn('platform', email), body);

  /** What a tenant can read in its own app, as its admin. */
  const READS = [
    '/api/me',
    '/api/slices',
    '/api/board/columns',
    '/api/settings',
    '/api/secrets',
    '/api/audit',
  ];

  /**
   * The wall, checked now: nothing marked as another tenant's is in anything a tenant can read, and
   * nothing marked as any tenant's is in anything the platform admin can read.
   */
  async function assertNoLeaks(step: string): Promise<void> {
    for (const w of worlds) {
      if (w === initech || !active.has(w.id)) continue;
      for (const path of READS) {
        const res = await asAdmin(w, 'GET', path);
        if (path === '/api/slices')
          expect(res.text, `${step}: ${w.id} reads its own`).toContain(`Slice of ${w.id}`);
        for (const other of worlds.filter((o) => o !== w)) {
          for (const mark of other.marks) {
            expect(res.text, `${step}: ${w.id} ${path} holds ${other.id}'s ${mark}`).not.toContain(mark);
          }
        }
      }
    }
    for (const path of [
      '/platform-api/tenants',
      '/platform-api/health',
      '/platform-api/audit',
      '/platform-api/me',
    ]) {
      const res = await onPlatform('GET', path);
      expect(res.status, `${step}: ${path}`).toBe(200);
      for (const w of worlds) {
        for (const mark of w.marks) {
          expect(res.text, `${step}: platform ${path} holds ${w.id}'s ${mark}`).not.toContain(mark);
        }
      }
      // No tenant's admin addresses either: only how many there are.
      expect(res.text, `${step}: ${path}`).not.toMatch(/admin@(acme|globex|initech)\.example/);
    }
  }

  beforeAll(async () => {
    vi.stubGlobal('fetch', outside);
    dir = mkdtempSync(join(tmpdir(), 'rf-platform-e2e-'));
    mkdirSync(join(dir, 'tenants'));
    Object.assign(env, {
      RANGEFINDER_PLATFORM_KEY: newKey(),
      ACME_STORE_KEY: newKey(),
      ACME_CHAT: 'https://chat.acme.example/hook',
      ...tenantEnv('acme'),
      ...tenantEnv('globex'),
    });
    // The listed tenant: its own config file, a store of its own, a morning post to its own chat.
    writeFileSync(
      join(dir, 'tenants', 'acme.json'),
      JSON.stringify({
        modules: { plan: false, review: false, boardSummary: true },
        tracker: tracker('acme'),
        sourceControl: sourceControl('acme'),
        notifier: { kind: 'webhook', urlEnv: 'ACME_CHAT' },
        schedule: { boardSummary: { at: '08:45', days: ['mon'], timeZone: 'Australia/Melbourne' } },
        identity: identityOf('acme'),
        admins: [acme.admin],
        store: { path: join(dir, 'acme.db'), keyEnv: 'ACME_STORE_KEY' },
      }),
    );
    writeFileSync(
      join(dir, 'platform.json'),
      JSON.stringify({
        server: { host: '127.0.0.1', port: 4400 },
        // Room for the scheduled tenant (pinned) and one more: so the other two take turns.
        maxHeld: 2,
        store: { path: join(dir, 'platform.db'), keyEnv: 'RANGEFINDER_PLATFORM_KEY' },
        platform: {
          adminHost: ADMIN_HOST,
          admins: ['pat@platform.example'],
          identity: { ...identityOf('platform') },
          // What a tenant made on the platform may name: its own prefix, and no variable of the platform's.
          passableEnv: ['GLOBEX_', 'INITECH_'],
        },
        tenants: [
          {
            id: 'acme',
            hosts: [acme.host],
            config: 'tenants/acme.json',
            passEnv: ['ACME_STORE_KEY', 'ACME_CHAT', ...Object.keys(tenantEnv('acme'))],
          },
        ],
      }),
    );
    // The same wiring as "rangefinder serve --platform".
    const opened = openPlatform(join(dir, 'platform.json'), env, 'needed');
    const serving = platformServing(opened, env, undefined, undefined, (line) => logged.push(line));
    server = await startServer(
      {
        registry: opened.registry,
        server: { ...opened.platform.file.server, port: 0 },
        maxHeld: opened.platform.file.maxHeld,
        ...(serving ? { platform: serving } : {}),
        onClose: opened.close,
      },
      { env, log: (line) => logged.push(line) },
    );
  });

  afterAll(async () => {
    await server?.close();
    vi.unstubAllGlobals();
  });

  test('it starts ready, the scheduled tenant is running, and hosts are told apart', async () => {
    expect((await call(server.url, 'anything.example', 'GET', '/healthz', null)).status).toBe(200);
    expect((await call(server.url, 'anything.example', 'GET', '/readyz', null)).json).toMatchObject({
      status: 'ready',
    });
    expect(logged.join('\n')).toMatch(/acme.*Board summary scheduled/);
    // A host that is no tenant's is refused, and there is no tenant API on the admin host.
    const stranger = await call(server.url, 'nobody.rf.example', 'GET', '/api/me', null);
    expect([stranger.status, stranger.json.error]).toEqual([404, 'unknown_tenant']);
    expect((await call(server.url, ADMIN_HOST, 'GET', '/api/me', null)).status).toBe(404);
    // And no platform API on a tenant's host.
    const hidden = await at(acme, 'GET', '/platform-api/tenants', await signIn('acme', acme.admin));
    expect([hidden.status, hidden.json.error]).toEqual([404, 'not_found']);
    await assertNoLeaks('start');
  });

  test('the platform admin makes two tenants, and only a platform admin may', async () => {
    const make = (w: World, extra: Record<string, unknown>) => ({
      id: w.id,
      name: w.id,
      hosts: [w.host],
      admins: [w.admin],
      identity: identityOf(w.id),
      ...extra,
    });
    // Nobody signed in: refused. A tenant's own admin on the admin host: refused. Their own sign-in is not the platform's.
    expect((await call(server.url, ADMIN_HOST, 'POST', '/platform-api/tenants', null, {})).status).toBe(401);
    const crossed = await call(
      server.url,
      ADMIN_HOST,
      'GET',
      '/platform-api/tenants',
      await signIn('acme', acme.admin),
    );
    expect(crossed.status).toBe(401);
    const notListed = await onPlatform('GET', '/platform-api/tenants', undefined, 'someone@platform.example');
    expect([notListed.status, notListed.json.error]).toEqual([403, 'forbidden']);

    const g = await onPlatform(
      'POST',
      '/platform-api/tenants',
      make(globex, {
        config: {
          modules: { plan: false, review: false, boardSummary: true },
          tracker: tracker('globex'),
          sourceControl: sourceControl('globex'),
        },
      }),
    );
    expect(g.status, g.text).toBeLessThan(300);
    // A tenant made with nothing: no tracker, every module off.
    const i = await onPlatform('POST', '/platform-api/tenants', make(initech, {}));
    expect(i.status, i.text).toBeLessThan(300);
    active.add('globex');
    const list = await onPlatform('GET', '/platform-api/tenants');
    expect((list.json.tenants as Array<{ id: string }>).map((t) => t.id).sort()).toEqual([
      'acme',
      'globex',
      'initech',
    ]);
    await assertNoLeaks('tenants made');
  });

  test('each tenant reads only its own slices, though the keys are the same, and its own tools', async () => {
    const titles = async (w: World) =>
      ((await asAdmin(w, 'GET', '/api/slices')).json.slices as Array<{ title: string }>)
        .map((s) => s.title)
        .sort();
    expect(await titles(acme)).toEqual(['Slice of acme: CLAIM-1', 'Slice of acme: CLAIM-2']);
    expect(await titles(globex)).toEqual(['Slice of globex: CLAIM-1', 'Slice of globex: CLAIM-9']);
    // CLAIM-9 is globex's alone.
    expect((await asAdmin(acme, 'GET', '/api/slices/CLAIM-9')).status).toBe(404);
    expect(((await asAdmin(acme, 'GET', '/api/slices/CLAIM-1')).json.slice as { title: string }).title).toBe(
      'Slice of acme: CLAIM-1',
    );
    // A person signed in at one tenant's provider is a stranger at the other's.
    expect((await at(globex, 'GET', '/api/slices', await signIn('acme', acme.admin))).status).toBe(401);
    expect((await at(acme, 'GET', '/api/slices', null)).status).toBe(401);
    // A tenant made with nothing has no tracker: it reads nothing, and nothing of anyone else's.
    const empty = await asAdmin(initech, 'GET', '/api/slices');
    for (const w of [acme, globex]) for (const mark of w.marks) expect(empty.text).not.toContain(mark);
    await assertNoLeaks('slices');
  });

  test("a tenant made on the platform changes its own admins from the app, which the platform's views report as a count and no other tenant feels", async () => {
    const me = await asAdmin(initech, 'GET', '/api/me');
    expect(me.json.tenantSettings).toBe(true);
    const before = await asAdmin(initech, 'GET', '/api/tenant-settings');
    expect(before.status).toBe(200);
    const globexBefore = await onPlatform('GET', '/platform-api/tenants/globex');
    const saved = await asAdmin(initech, 'PUT', '/api/tenant-settings', {
      sections: { admins: [initech.admin, 'second@initech.example'] },
      version: before.json.version,
    });
    expect(saved.status, saved.text).toBe(200);
    // The new admin is let in by the rebuilt tenant, with no restart.
    const second = await at(
      initech,
      'GET',
      '/api/tenant-settings',
      await signIn('initech', 'second@initech.example'),
    );
    expect(second.status).toBe(200);
    expect(second.json.version).toBe((before.json.version as number) + 1);
    // The platform admin is told a tenant has two admins, and that a tenant admin saved: no address.
    const view = await onPlatform('GET', '/platform-api/tenants/initech');
    expect(JSON.stringify(view.json)).toContain('"adminCount":2');
    const audit = await onPlatform('GET', '/platform-api/audit?tenant=initech');
    expect(audit.text).toContain('tenant.settings-saved');
    expect(audit.text).not.toContain('second@initech.example');
    expect((await onPlatform('GET', '/platform-api/tenants/globex')).text).toBe(globexBefore.text);
    // A tenant listed in the platform file is changed there: the page is not offered, and the route says so.
    expect((await asAdmin(acme, 'GET', '/api/me')).json.tenantSettings).toBeUndefined();
    const listed = await asAdmin(acme, 'GET', '/api/tenant-settings');
    expect([listed.status, listed.json.error]).toEqual([404, 'not_available']);
    // Another tenant's admin, on this tenant's host, is a stranger.
    expect(
      (await at(initech, 'GET', '/api/tenant-settings', await signIn('globex', globex.admin))).status,
    ).toBe(401);
    await assertNoLeaks('tenant settings');
  });

  test("the board is each tenant's own, and each fake Jira and GitHub was asked with its own account and for its own repos", async () => {
    for (const w of [acme, globex]) {
      expect((await asAdmin(w, 'GET', '/api/board/columns')).status).toBe(200);
    }
    for (const w of [acme, globex]) {
      expect(w.jira?.requests.length).toBeGreaterThan(0);
      for (const r of w.jira?.requests ?? []) {
        const auth = new Headers(r.init.headers).get('authorization') ?? '';
        expect(Buffer.from(auth.replace('Basic ', ''), 'base64').toString()).toBe(
          `bot@${w.id}.example:jira-token-${w.id}`,
        );
      }
      const asked = (w.github?.calls ?? []).map((c) => c.path).join('\n');
      expect(asked).toContain(`/repos/${w.id}-org/${w.id}-repo`);
      for (const other of [acme, globex].filter((o) => o !== w)) expect(asked).not.toContain(other.id);
    }
    await assertNoLeaks('board');
  });

  test("settings, secrets and admins are each tenant's own, and the audit says whose", async () => {
    // A signed-in person who is no admin may read, not write.
    const member = await signIn('acme', acme.member);
    expect((await at(acme, 'PUT', '/api/settings/board.limits', member, { value: LIMITS })).status).toBe(403);
    // Writes: acme (a listed tenant, with its store from its config) and globex (made on the platform).
    expect((await asAdmin(acme, 'PUT', '/api/settings/board.limits', { value: LIMITS })).status).toBe(200);
    expect(
      (await asAdmin(acme, 'PUT', '/api/secrets/ACME_ONLY', { value: acme.secret, purpose: 'other' })).status,
    ).toBe(200);
    expect(
      (await asAdmin(globex, 'PUT', '/api/secrets/GLOBEX_ONLY', { value: globex.secret, purpose: 'other' }))
        .status,
    ).toBe(200);
    // The other's admin, signed in at its own provider, has no say over a tenant that is not its own.
    expect(
      (
        await at(globex, 'PUT', '/api/settings/board.limits', await signIn('acme', acme.admin), {
          value: LIMITS,
        })
      ).status,
    ).toBe(401);
    expect((await asAdmin(acme, 'GET', '/api/settings')).text).toContain('"source":"app"');
    expect((await asAdmin(globex, 'GET', '/api/settings')).text).not.toContain('"source":"app"');
    const secretsOf = async (w: World) => (await asAdmin(w, 'GET', '/api/secrets')).text;
    expect(await secretsOf(acme)).toContain('ACME_ONLY');
    expect(await secretsOf(acme)).not.toContain('GLOBEX_ONLY');
    expect(await secretsOf(globex)).not.toContain('ACME_ONLY');
    // Every audit entry is the tenant's own, and says so.
    const mine = (await asAdmin(acme, 'GET', '/api/audit')).json.entries as Array<{ tenant?: string }>;
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((entry) => entry.tenant === 'acme')).toBe(true);
    expect((await asAdmin(globex, 'GET', '/api/audit')).text).not.toContain('board.limits');
    await assertNoLeaks('settings');
  });

  test('suspending a tenant from the platform API stops it at once and touches no other; resuming brings it back with its data', async () => {
    const down = await onPlatform('POST', '/platform-api/tenants/globex/suspend');
    expect(down.status, down.text).toBe(200);
    active.delete('globex');
    const refused = await asAdmin(globex, 'GET', '/api/slices');
    expect([refused.status, refused.json.error]).toEqual([503, 'tenant_suspended']);
    expect((await call(server.url, globex.host, 'GET', '/healthz', null)).status).toBe(200);
    expect((await asAdmin(acme, 'GET', '/api/slices')).status).toBe(200);
    // The tenant listed in the file is changed in the file, not here.
    const listed = await onPlatform('POST', '/platform-api/tenants/acme/suspend');
    expect([listed.status, listed.json.error]).toEqual([409, 'listed_in_file']);
    expect((await asAdmin(acme, 'GET', '/api/slices')).status).toBe(200);
    await assertNoLeaks('suspended');

    expect((await onPlatform('POST', '/platform-api/tenants/globex/resume')).status).toBe(200);
    active.add('globex');
    expect((await asAdmin(globex, 'GET', '/api/slices')).status).toBe(200);
    // Its secret, in its own store under its own key, is still there after being let go and built again.
    expect((await asAdmin(globex, 'GET', '/api/secrets')).text).toContain('GLOBEX_ONLY');
    await assertNoLeaks('resumed');
  });

  test('with room for two, the scheduled tenant stays and the other two take turns, each keeping what it stored', async () => {
    const health = async () =>
      Object.fromEntries(
        (
          (await onPlatform('GET', '/platform-api/health')).json.tenants as Array<{
            id: string;
            held: boolean;
            scheduleRunning: boolean;
          }>
        ).map((t) => [t.id, t]),
      );
    for (const w of [globex, initech, globex, initech, globex]) {
      expect((await asAdmin(w, 'GET', '/api/me')).status).toBe(200);
      const held = await health();
      expect(held.acme).toMatchObject({ held: true, scheduleRunning: true });
      expect(Object.values(held).filter((t) => t.held).length).toBeLessThanOrEqual(2);
      expect(held[w.id]?.held).toBe(true);
      await assertNoLeaks(`turn of ${w.id}`);
    }
    // Let go and built again, globex still has its own secret and acme its own setting.
    expect((await asAdmin(globex, 'GET', '/api/secrets')).text).toContain('GLOBEX_ONLY');
    expect((await asAdmin(acme, 'GET', '/api/settings')).text).toContain('"source":"app"');
    // The scheduled tenant is still ready to post, and nothing has been posted to any other's chat.
    expect(globex.chat).toEqual([]);
    expect(initech.chat).toEqual([]);
  });

  test("the platform audit log records each act by its admin, and holds nothing of any tenant's work", async () => {
    const entries = (await onPlatform('GET', '/platform-api/audit?limit=50')).json.entries as Array<{
      action: string;
      tenant: string | null;
      by: { email: string };
    }>;
    const acts = entries.map((e) => `${e.action}:${e.tenant ?? ''}`);
    expect(acts).toEqual(
      expect.arrayContaining([
        'tenant.created:globex',
        'tenant.created:initech',
        'tenant.suspended:globex',
        'tenant.resumed:globex',
      ]),
    );
    expect(acts).toContain('tenant.settings-saved:initech');
    // Each act is by the platform admin who did it, but for a change a tenant's own admin made, which names no person.
    expect(
      entries.every(
        (e) =>
          e.by.email === (e.action === 'tenant.settings-saved' ? 'tenant:initech' : 'pat@platform.example'),
      ),
    ).toBe(true);
    const file = readFileSync(join(dir, 'platform-audit.jsonl'), 'utf8');
    for (const w of worlds) for (const mark of w.marks) expect(file).not.toContain(mark);
    expect(file.trim().split('\n').length).toBeGreaterThanOrEqual(acts.length);
    await assertNoLeaks('end');
  });

  test('no secret was written to a log line', () => {
    const lines = logged.join('\n');
    for (const w of worlds) expect(lines).not.toContain(`jira-token-${w.id}`);
    expect(lines).not.toContain(env.RANGEFINDER_PLATFORM_KEY ?? 'none');
    expect(lines).not.toContain(env.ACME_STORE_KEY ?? 'none');
  });
});
