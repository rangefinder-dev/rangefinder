import { fileURLToPath } from 'node:url';
import {
  compose,
  type Deps,
  defaultTenant,
  type Live,
  loadConfig,
  type RangefinderConfig,
  type Tenant,
  type TenantRegistry,
  type TenantResolver,
} from '@rangefinder-dev/compose';
import { currentTenantId, type NotifierMessage } from '@rangefinder-dev/ports';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { scheduleBackground } from './tenant-background.js';
import { createTenantHost, type TenantHost, type TenantRuntime } from './tenants.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const MELBOURNE = {
  at: '08:45',
  days: ['mon', 'tue', 'wed', 'thu', 'fri'] as const,
  timeZone: 'Australia/Melbourne',
};
/** Monday 07:00 in Melbourne. */
const START = '2026-11-22T20:00:00Z';
const HOUR = 3_600_000;

/** What one tenant's notifier saw: the message, and the tenant that was running when it was sent. */
interface Posted {
  text: string;
  tenant: string;
}

interface Fake {
  tenant: Tenant;
  posted: Posted[];
  closed: number;
  failPosts: boolean;
}

const fakes = new Map<string, Fake>();
let tenants: Tenant[];
let lines: string[];
let errors: unknown[];
let host: TenantHost;

function tenantOf(id: string, over: { scheduled?: boolean; status?: Tenant['status'] } = {}): Tenant {
  const base = loadConfig(DEMO);
  const schedule =
    over.scheduled === false ? {} : { boardSummary: { ...MELBOURNE, days: [...MELBOURNE.days] } };
  const config: RangefinderConfig = { ...base, schedule };
  return { id, name: id, status: over.status ?? 'active', hosts: [`${id}.rf.example`], config, env: {} };
}

/** A runtime with a notifier of its own. Nothing outside the process is reached. */
function build(tenant: Tenant): TenantRuntime {
  const fake: Fake = { tenant, posted: [], closed: 0, failPosts: false };
  // The newest build of a tenant is the one a test looks at; an older one keeps its own list.
  fakes.set(tenant.id, fake);
  const deps: Deps = compose(tenant.config);
  deps.notifier = {
    send: async (message: NotifierMessage) => {
      if (fake.failPosts) throw new Error(`https://hooks.${tenant.id}.example/secret refused`);
      fake.posted.push({ text: message.text, tenant: currentTenantId() });
    },
  };
  const live = {
    deps: () => deps,
    close: () => {
      fake.closed += 1;
    },
  } as unknown as Live;
  return { app: { fetch: () => new Response('ok') }, live };
}

const registry: TenantRegistry = {
  get: async (id) => tenants.find((t) => t.id === id) ?? null,
  byHost: async (hostName) => tenants.find((t) => t.hosts.includes(hostName)) ?? null,
  list: async () => [...tenants],
};
const resolver: TenantResolver = {
  resolve: async ({ host: hostName }) => registry.byHost(hostName.split(':')[0] ?? ''),
};

function makeHost(over: { maxHeld?: number; syncEveryMs?: number } = {}): TenantHost {
  return createTenantHost({
    resolver,
    registry,
    build,
    background: scheduleBackground({ log: (line) => void lines.push(line) }),
    logError: (error) => void errors.push(error),
    ...over,
  });
}

const request = (id: string) =>
  host.app.request(`http://${id}.rf.example/`, { headers: { host: `${id}.rf.example` } });
/** Moves the clock and lets the work it starts finish. */
const pass = async (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(START));
  fakes.clear();
  lines = [];
  errors = [];
  tenants = [tenantOf('acme'), tenantOf('globex'), tenantOf('initech', { scheduled: false })];
  host = makeHost();
});

afterEach(async () => {
  await host.close();
  vi.useRealTimers();
});

describe('background work, per tenant', () => {
  test('start builds each tenant that has a schedule, with no request, and not the others', async () => {
    await host.start();
    expect(host.held().sort()).toEqual(['acme', 'globex']);
    expect(host.running().sort()).toEqual(['acme', 'globex']);
    expect(fakes.has('initech')).toBe(false);
  });

  test('each tenant posts at its own time to its own notifier, with its own id in scope', async () => {
    await host.start();
    await pass(2 * HOUR);
    for (const id of ['acme', 'globex']) {
      expect(fakes.get(id)?.posted).toHaveLength(1);
      expect(fakes.get(id)?.posted[0]?.tenant).toBe(id);
    }
    await pass(24 * HOUR);
    expect(fakes.get('acme')?.posted).toHaveLength(2);
  });

  test('a failing job is caught and logged under its own tenant, and the other still posts', async () => {
    await host.start();
    const acme = fakes.get('acme');
    if (acme) acme.failPosts = true;
    await pass(2 * HOUR);
    expect(fakes.get('globex')?.posted).toHaveLength(1);
    expect(acme?.posted).toHaveLength(0);
    const failure = lines.find((line) => line.includes('could not be sent'));
    expect(failure).toMatch(/^\[tenant acme\] /);
    // The address in the failure is never in the line.
    expect(lines.join('\n')).not.toContain('secret');
    // And the next day goes on as normal.
    if (acme) acme.failPosts = false;
    await pass(24 * HOUR);
    expect(acme?.posted).toHaveLength(1);
  });

  test('every line carries the tenant id', async () => {
    await host.start();
    const scheduled = lines.filter((line) => line.includes('scheduled'));
    expect(scheduled.map((line) => line.split(' ').slice(0, 2).join(' ')).sort()).toEqual([
      '[tenant acme]',
      '[tenant globex]',
    ]);
  });

  test('a tenant that fails to start its work is logged, answers requests, and is not pinned', async () => {
    const throwing = scheduleBackground();
    host = createTenantHost({
      resolver,
      registry,
      build,
      background: {
        wanted: throwing.wanted,
        start: (tenant, runtime) => {
          if (tenant.id === 'acme') throw new Error('broken');
          return throwing.start(tenant, runtime);
        },
      },
      logError: (error) => void errors.push(error),
    });
    await host.start();
    expect(errors).toHaveLength(1);
    expect(host.running()).toEqual(['globex']);
    expect((await request('acme')).status).toBe(200);
  });
});

describe('pinned runtimes', () => {
  test('a tenant with running work is never let go to make room', async () => {
    host = makeHost({ maxHeld: 2 });
    await host.start();
    // Both held runtimes are pinned: a third tenant has no room, and is told so.
    expect((await request('initech')).status).toBe(503);
    expect(host.held().sort()).toEqual(['acme', 'globex']);
  });

  test('tenants without work are let go around the pinned one', async () => {
    tenants = [
      tenantOf('acme'),
      tenantOf('initech', { scheduled: false }),
      tenantOf('hooli', { scheduled: false }),
    ];
    host = makeHost({ maxHeld: 2 });
    await host.start();
    expect((await request('initech')).status).toBe(200);
    expect((await request('hooli')).status).toBe(200);
    expect(host.held().sort()).toEqual(['acme', 'hooli']);
    expect(host.running()).toEqual(['acme']);
  });

  test('a tenant first met by a request is pinned too, once its work is running', async () => {
    await request('acme');
    expect(host.running()).toEqual(['acme']);
    await pass(2 * HOUR);
    expect(fakes.get('acme')?.posted).toHaveLength(1);
  });
});

describe('stopping', () => {
  test('a suspended tenant stops posting, is closed, and starts again when resumed', async () => {
    await host.start();
    const acme = tenants.find((t) => t.id === 'acme') as Tenant;
    tenants = tenants.map((t) => (t === acme ? { ...acme, status: 'suspended' } : t));
    await host.sync();
    expect(host.running()).toEqual(['globex']);
    await pass(2 * HOUR);
    expect(fakes.get('acme')?.posted).toHaveLength(0);
    expect(fakes.get('acme')?.closed).toBe(1);
    expect(fakes.get('globex')?.posted).toHaveLength(1);
    tenants = tenants.map((t) => (t.id === 'acme' ? { ...acme, status: 'active' } : t));
    await host.sync();
    expect(host.running().sort()).toEqual(['acme', 'globex']);
  });

  test('a tenant removed from the registry stops', async () => {
    await host.start();
    tenants = tenants.filter((t) => t.id !== 'acme');
    await host.sync();
    expect(host.held()).toEqual(['globex']);
    await pass(2 * HOUR);
    expect(fakes.get('acme')?.posted).toHaveLength(0);
  });

  test('an edited tenant is rebuilt: the old schedule stops and the new one runs once', async () => {
    await host.start();
    const old = fakes.get('acme');
    tenants = tenants.map((t) => (t.id === 'acme' ? { ...t, name: 'Acme Ltd' } : t));
    await host.sync();
    const fresh = fakes.get('acme');
    expect(fresh).not.toBe(old);
    expect(old?.closed).toBe(1);
    await pass(2 * HOUR);
    expect(old?.posted).toHaveLength(0);
    expect(fresh?.posted).toHaveLength(1);
  });

  test('an edit that removes the schedule leaves the tenant unpinned', async () => {
    await host.start();
    tenants = tenants.map((t) => (t.id === 'acme' ? tenantOf('acme', { scheduled: false }) : t));
    await host.sync();
    expect(host.running()).toEqual(['globex']);
    expect(host.held()).toEqual(['globex']);
  });

  test('release and close stop the work', async () => {
    await host.start();
    await host.release('acme');
    expect(host.running()).toEqual(['globex']);
    await host.close();
    expect(host.running()).toEqual([]);
    await pass(2 * HOUR);
    expect(fakes.get('acme')?.posted).toHaveLength(0);
    expect(fakes.get('globex')?.posted).toHaveLength(0);
  });

  test('the registry is looked through again on a timer', async () => {
    host = makeHost({ syncEveryMs: 1000 });
    await host.start();
    tenants = tenants.filter((t) => t.id !== 'globex');
    await pass(1500);
    expect(host.running()).toEqual(['acme']);
    tenants = [...tenants, tenantOf('hooli')];
    await pass(1000);
    expect(host.running().sort()).toEqual(['acme', 'hooli']);
  });
});

describe('the default tenant', () => {
  test('its lines are exactly as they were, with no tenant in them', async () => {
    const config = {
      ...loadConfig(DEMO),
      schedule: { boardSummary: { ...MELBOURNE, days: [...MELBOURNE.days] } },
    };
    tenants = [defaultTenant(config, {})];
    host = makeHost();
    await host.start();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^Board summary scheduled: next at /);
    await pass(2 * HOUR);
    expect(lines.at(-1)).toBe('Scheduled board summary sent.');
    expect(fakes.get('default')?.posted[0]?.tenant).toBe('default');
  });
});

describe('the scheduled document check, per tenant', () => {
  const document = { name: 'Upload design', link: 'https://wiki.example.com/x', repos: ['web'] };
  const tenantWithCheck = (id: string): Tenant => {
    const base = tenantOf(id, { scheduled: false });
    return {
      ...base,
      config: {
        ...base.config,
        schedule: { documentCheck: { ...MELBOURNE, days: [...MELBOURNE.days] } },
        agentJobs: {
          ...base.config.agentJobs,
          documentCheck: { documents: [document], postProposals: false },
        },
      },
    };
  };

  test('a tenant with only the document check is built at start, and asks its own runner for each document, as itself', async () => {
    const asked: Array<{ tenant: string; kind: string; document?: string; actor: unknown }> = [];
    tenants = [tenantWithCheck('acme'), tenantOf('initech', { scheduled: false })];
    host = createTenantHost({
      resolver,
      registry,
      build: (tenant) => {
        const runtime = build(tenant);
        const jobs = {
          start: async (request: { kind: string; document?: string }, actor: unknown) => {
            asked.push({ tenant: currentTenantId(), ...request, actor });
            return {};
          },
        };
        return { ...runtime, jobs: jobs as unknown as NonNullable<TenantRuntime['jobs']> };
      },
      background: scheduleBackground({ log: (line) => void lines.push(line) }),
      logError: (error) => void errors.push(error),
    });
    await host.start();
    expect(host.running()).toEqual(['acme']);
    await pass(2 * HOUR);
    // Nobody asked: the schedule is no person, and it is the tenant's own scope that runs.
    expect(asked).toEqual([
      { tenant: 'acme', kind: 'document-check', document: 'Upload design', actor: null },
    ]);
    expect(
      lines
        .filter((line) => line.includes('document check'))
        .every((line) => line.startsWith('[tenant acme] ')),
    ).toBe(true);
    await pass(24 * HOUR);
    expect(asked).toHaveLength(2);
  });

  test('both schedules are stopped when the tenant is', async () => {
    const stopped: string[] = [];
    const base = tenantWithCheck('acme');
    const tenant: Tenant = {
      ...base,
      config: {
        ...base.config,
        schedule: { ...base.config.schedule, boardSummary: { ...MELBOURNE, days: [...MELBOURNE.days] } },
      },
    };
    const runtime = build(tenant);
    const started = scheduleBackground({ setTimer: () => () => void stopped.push('stopped') }).start(tenant, {
      ...runtime,
      jobs: { start: async () => ({}) } as unknown as NonNullable<TenantRuntime['jobs']>,
    });
    started?.stop();
    expect(stopped).toHaveLength(2);
  });
});
