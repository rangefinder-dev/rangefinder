import type { AgentRuntime } from '@rangefinder-dev/ports';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test, vi } from 'vitest';
import { compose } from './compose.js';
import { RangefinderConfigSchema } from './config.js';
import {
  assertPublicHost,
  budgetedAgent,
  denyingLookup,
  guardedFetch,
  OutboundRefused,
  PlatformLimits,
  TokenBucketLimiter,
  WindowBudget,
} from './limits.js';

test('a token bucket allows a burst, refuses, then refills', () => {
  let now = 0;
  const bucket = new TokenBucketLimiter({ perMinute: 60, burst: 3, now: () => now });
  expect([1, 2, 3].map(() => bucket.take('a').ok)).toEqual([true, true, true]);
  const refused = bucket.take('a');
  expect(refused).toEqual({ ok: false, retryAfterMs: 1000 });
  expect(bucket.take('b').ok).toBe(true);
  now = 1000;
  expect(bucket.take('a').ok).toBe(true);
});

test('a token bucket forgets the least recently used key past its cap', () => {
  const bucket = new TokenBucketLimiter({ perMinute: 1, burst: 1, maxKeys: 2, now: () => 0 });
  bucket.take('a');
  bucket.take('b');
  bucket.take('c');
  // "a" was forgotten, so it starts full again.
  expect(bucket.take('a').ok).toBe(true);
});

test('a window budget spends, refuses without spending, and resets', () => {
  let now = 0;
  const budget = new WindowBudget({ limit: 3, windowMs: 1000, now: () => now });
  expect(budget.spend('t', 2)).toEqual({ ok: true, remaining: 1 });
  expect(budget.spend('t', 2)).toEqual({ ok: false, resetInMs: 1000 });
  expect(budget.spend('t')).toEqual({ ok: true, remaining: 0 });
  expect(budget.spend('other').ok).toBe(true);
  now = 1000;
  expect(budget.spend('t')).toEqual({ ok: true, remaining: 2 });
});

const resolveTo = (map: Record<string, string[]>) => async (host: string) => {
  const found = map[host];
  if (!found) throw new Error('nxdomain');
  return found;
};

test('the deny list refuses loopback, private, link-local and names that resolve there', async () => {
  const resolve = resolveTo({
    'fine.example': ['93.184.216.34'],
    'sneaky.example': ['93.184.216.34', '10.0.0.5'],
    'meta.example': ['169.254.169.254'],
  });
  await expect(assertPublicHost('fine.example', { resolve })).resolves.toBeUndefined();
  await expect(assertPublicHost('93.184.216.34', { resolve })).resolves.toBeUndefined();
  for (const host of [
    'localhost',
    '127.0.0.1',
    '10.1.2.3',
    '192.168.0.1',
    '169.254.169.254',
    '[::1]',
    '::ffff:127.0.0.1',
    'fd00::1',
    'printer.local',
    'sneaky.example',
    'meta.example',
    'missing.example',
    '',
  ]) {
    await expect(assertPublicHost(host, { resolve })).rejects.toBeInstanceOf(OutboundRefused);
  }
});

test('an allowed host name passes although it is internal', async () => {
  const resolve = resolveTo({ 'jira.corp.example': ['10.0.0.9'] });
  await expect(
    assertPublicHost('jira.corp.example', { resolve, allowHosts: ['jira.corp.example'] }),
  ).resolves.toBeUndefined();
});

test('denyingLookup refuses at connect time using the same answer it would connect to', async () => {
  const answers: Record<string, { address: string; family: number }[]> = {
    'good.example': [{ address: '93.184.216.34', family: 4 }],
    'bad.example': [{ address: '127.0.0.1', family: 4 }],
  };
  const lookup = denyingLookup({ lookup: async (host) => answers[host] ?? [] });
  const call = (host: string, all = false) =>
    new Promise<unknown>((resolve) => {
      lookup(host, { all }, (error, address, family) => resolve({ error: error?.message, address, family }));
    });
  expect(await call('good.example')).toMatchObject({ address: '93.184.216.34', family: 4 });
  expect(await call('good.example', true)).toMatchObject({
    address: [{ address: '93.184.216.34', family: 4 }],
  });
  expect(await call('bad.example')).toMatchObject({ error: expect.stringContaining('inside a network') });
  expect(await call('none.example')).toMatchObject({ error: expect.stringContaining('could not be found') });
});

test('guarded fetch counts calls and refuses past the budget, and never calls out when refused', async () => {
  const inner = vi.fn(async () => new Response('ok'));
  const budget = new WindowBudget({ limit: 2, windowMs: 1000, now: () => 0 });
  const resolve = resolveTo({ 'hooks.example': ['93.184.216.34'], 'inside.example': ['10.0.0.1'] });
  const guarded = guardedFetch({ inner, key: 't', budget, deny: { resolve } });
  await guarded('https://hooks.example/x');
  await guarded(new URL('https://hooks.example/y'));
  await expect(guarded('https://hooks.example/z')).rejects.toThrow('budget is used up');
  expect(inner).toHaveBeenCalledTimes(2);
  const other = guardedFetch({ inner, key: 'u', deny: { resolve } });
  await expect(other('https://inside.example/')).rejects.toBeInstanceOf(OutboundRefused);
  expect(inner).toHaveBeenCalledTimes(2);
});

test('a budgeted agent counts run, explore and edit, and refuses with the limits code', async () => {
  const agent: AgentRuntime = {
    run: vi.fn(async () => ({ text: 'a' })),
    explore: vi.fn(async () => ({ text: 'b' })),
  };
  const wrapped = budgetedAgent(agent, new WindowBudget({ limit: 2, windowMs: 1000, now: () => 0 }), 't');
  expect(wrapped.edit).toBeUndefined();
  await wrapped.run({ prompt: 'x' });
  await wrapped.explore?.({ prompt: 'x', dirs: [] });
  const refused = await wrapped.run({ prompt: 'x' }).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(PortUnavailableError);
  expect(((refused as PortUnavailableError).cause as { code: string }).code).toBe('limits');
  expect(agent.run).toHaveBeenCalledTimes(1);
});

test('with no limits configured nothing is applied, to any tenant', () => {
  const limits = new PlatformLimits();
  for (let i = 0; i < 5000; i++) expect(limits.admit('default').ok).toBe(true);
  expect(limits.outboundFor('acme')).toBeUndefined();
  expect(limits.admitUnknownHost('x.example').ok).toBe(true);
});

test('the defaults never block the default tenant, but do cover others', () => {
  const limits = PlatformLimits.withDefaults({ tenantRequests: { perMinute: 1, burst: 2 } });
  for (let i = 0; i < 100; i++) expect(limits.admit('default').ok).toBe(true);
  expect(limits.outboundFor('default')).toBeUndefined();
  expect([1, 2, 3].map(() => limits.admit('acme').ok)).toEqual([true, true, false]);
  expect(limits.admit('globex').ok).toBe(true);
  expect(limits.outboundFor('acme')).toBeDefined();
});

test('the default tenant is limited when asked for', () => {
  const limits = new PlatformLimits({
    tenantRequests: { perMinute: 1, burst: 1 },
    includeDefaultTenant: true,
  });
  expect([limits.admit('default').ok, limits.admit('default').ok]).toEqual([true, false]);
});

test('the platform limit is shared by all tenants', () => {
  const limits = new PlatformLimits({ platformRequests: { perMinute: 1, burst: 2 } });
  expect([limits.admit('a').ok, limits.admit('b').ok, limits.admit('a').ok]).toEqual([true, true, false]);
});

test('unknown hosts are limited in total and per name', () => {
  const limits = new PlatformLimits({
    unknownHosts: { all: { perMinute: 1, burst: 5 }, perHost: { perMinute: 1, burst: 2 } },
  });
  expect(limits.admitUnknownHost('a.example').ok).toBe(true);
  expect(limits.admitUnknownHost('A.example').ok).toBe(true);
  expect(limits.admitUnknownHost('a.example').ok).toBe(false);
  expect(limits.admitUnknownHost('b.example').ok).toBe(true);
  // Five used in all: the sixth name is refused whatever its own count.
  expect(limits.admitUnknownHost('c.example').ok).toBe(true);
  expect(limits.admitUnknownHost('d.example').ok).toBe(false);
});

test('compose gives a tenant its budgets on the notifier and the model runtime', async () => {
  const calls: string[] = [];
  // Not pinned: this test stands in for the global fetch, which a pinned connection does not use.
  const limits = new PlatformLimits({
    tenantOutbound: { limit: 1, windowMs: 60_000 },
    tenantModelCalls: { limit: 0, windowMs: 60_000 },
    pinConnections: false,
  });
  const outbound = limits.outboundFor('acme');
  if (!outbound) throw new Error('no controls');
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string) => {
    calls.push(String(input));
    return new Response('ok');
  }) as typeof fetch;
  try {
    const deps = compose(
      RangefinderConfigSchema.parse({
        modules: { plan: false, review: false, boardSummary: true },
        tracker: { kind: 'memory' },
        identity: {
          kind: 'trusted-proxy',
          header: 'x-proxy-assertion',
          jwksUrl: 'https://proxy.example/keys',
          issuer: 'https://proxy.example',
          audience: 'rangefinder',
        },
        notifier: { kind: 'webhook', urlEnv: 'CHAT_URL' },
        agent: { kind: 'command', command: ['true'] },
      }),
      { CHAT_URL: 'https://93.184.216.34/hook' },
      { outbound, tenant: 'acme' },
    );
    // The first post spends the one outbound request; the notifier takes the failure as its own.
    await deps.notifier?.send({ text: 'one' } as never).catch(() => undefined);
    await deps.notifier?.send({ text: 'two' } as never).catch(() => undefined);
    expect(calls).toHaveLength(1);
    await expect(deps.agent?.run({ prompt: 'x' })).rejects.toBeInstanceOf(PortUnavailableError);
  } finally {
    globalThis.fetch = real;
  }
});

test('looking at a token bucket spends nothing', () => {
  let now = 0;
  const bucket = new TokenBucketLimiter({ perMinute: 60, burst: 2, now: () => now });
  for (let i = 0; i < 10; i++) expect(bucket.peek('k').ok).toBe(true);
  expect([bucket.take('k').ok, bucket.take('k').ok, bucket.take('k').ok]).toEqual([true, true, false]);
  const refused = bucket.peek('k');
  expect(refused.ok).toBe(false);
  expect(bucket.peek('k')).toEqual(refused);
  now += 1000;
  expect(bucket.peek('k').ok).toBe(true);
  expect(bucket.take('k').ok).toBe(true);
  expect(bucket.peek('never-seen').ok).toBe(true);
});

test('a host that would be refused as unknown is known to be so without spending anything', () => {
  const limits = new PlatformLimits({
    unknownHosts: { all: { perMinute: 1, burst: 3 }, perHost: { perMinute: 1, burst: 2 } },
  });
  expect(limits.unknownHostBlocked('a.example').ok).toBe(true);
  expect(limits.admitUnknownHost('a.example').ok).toBe(true);
  expect(limits.admitUnknownHost('a.example').ok).toBe(true);
  // That name's own bucket is spent: it is blocked, others are not, and looking never counts.
  for (let i = 0; i < 5; i++) expect(limits.unknownHostBlocked('A.example').ok).toBe(false);
  expect(limits.unknownHostBlocked('b.example').ok).toBe(true);
  expect(limits.admitUnknownHost('b.example').ok).toBe(true);
  // Three in all are spent: now every name is blocked.
  expect(limits.unknownHostBlocked('c.example').ok).toBe(false);
  expect(new PlatformLimits().unknownHostBlocked('x.example').ok).toBe(true);
});

test('the platform admin host has a request limit of its own, and the defaults set one', () => {
  expect(new PlatformLimits().admitPlatformAdmin().ok).toBe(true);
  const limits = new PlatformLimits({ platformAdminRequests: { perMinute: 1, burst: 2 } });
  expect([1, 2, 3].map(() => limits.admitPlatformAdmin().ok)).toEqual([true, true, false]);
  // It is not the tenants' bucket: tenants are unaffected.
  expect(limits.admit('acme').ok).toBe(true);
  const defaults = PlatformLimits.withDefaults();
  for (let i = 0; i < 60; i++) expect(defaults.admitPlatformAdmin().ok).toBe(true);
  expect(defaults.admitPlatformAdmin().ok).toBe(false);
});

test('a tenant admin address is checked against the same deny list, and nothing is checked where there is none', async () => {
  const resolve = async (host: string) => (host === 'inside.example' ? ['10.0.0.5'] : ['93.184.216.34']);
  const limits = new PlatformLimits({ denyPrivate: { resolve } });
  await expect(limits.assertReachable('fine.example')).resolves.toBeUndefined();
  await expect(limits.assertReachable('inside.example')).rejects.toBeInstanceOf(OutboundRefused);
  await expect(limits.assertReachable('localhost')).rejects.toBeInstanceOf(OutboundRefused);
  await expect(new PlatformLimits({}).assertReachable('inside.example')).resolves.toBeUndefined();
});

const stubAgent: AgentRuntime = { run: async () => ({ text: 'ok' }) };

/** Spends `times` of a tenant's outbound or model budget through the real wrappers; true when all were allowed. */
async function spend(limits: PlatformLimits, tenant: string, what: 'outbound' | 'models', times: number) {
  const controls = limits.outboundFor(tenant);
  if (!controls) throw new Error('no controls');
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response('ok')) as typeof fetch;
  try {
    for (let i = 0; i < times; i += 1) {
      try {
        if (what === 'outbound') await controls.fetch('https://93.184.216.34/x');
        else await controls.wrapAgent(stubAgent).run({ prompt: 'x' });
      } catch {
        return false;
      }
    }
    return true;
  } finally {
    globalThis.fetch = real;
  }
}

describe('keeping budgets across a restart', () => {
  const DAYMS = 86_400_000;
  type Row = { key: string; windowStart: number; used: number };
  const memorySink = () => {
    const saved = new Map<string, Row[]>();
    let writes = 0;
    return {
      saved,
      writes: () => writes,
      saveBudgetCounters: (name: string, rows: readonly Row[]) => {
        writes += 1;
        saved.set(name, [...rows]);
      },
      loadBudgetCounters: (name: string) => [...(saved.get(name) ?? [])],
    };
  };
  const fakeTimer = () => {
    const ticks: (() => void)[] = [];
    const setTimer = ((fn: () => void) => {
      ticks.push(fn);
      return { unref: () => undefined };
    }) as unknown as typeof setInterval;
    return { ticks, setTimer };
  };

  test('a restart does not give a tenant its budget back', async () => {
    let at = 1_000_000;
    const config = {
      tenantOutbound: { limit: 3, windowMs: 3_600_000 },
      tenantModelCalls: { limit: 2, windowMs: DAYMS },
      pinConnections: false,
    };
    const sink = memorySink();
    const first = new PlatformLimits(config, () => at);
    const timer = fakeTimer();
    const kept = first.persistTo(sink, { setTimer: timer.setTimer });
    // Spend outbound twice and one model call through the budgets themselves.
    expect(await spend(first, 'acme', 'outbound', 2)).toBe(true);
    expect(await spend(first, 'acme', 'models', 1)).toBe(true);
    kept.stop();
    expect(sink.saved.get('outbound')).toEqual([{ key: 'acme', windowStart: 1_000_000, used: 2 }]);

    at += 60_000;
    const second = new PlatformLimits(config, () => at);
    second.persistTo(sink, { setTimer: timer.setTimer });
    expect(await spend(second, 'acme', 'outbound', 1)).toBe(true); // the third
    expect(await spend(second, 'acme', 'outbound', 1)).toBe(false); // over: it did not start from zero
    expect(await spend(second, 'acme', 'models', 1)).toBe(true);
    expect(await spend(second, 'acme', 'models', 1)).toBe(false);
  });

  test('a window that ended while the server was down is not carried over', async () => {
    const config = { tenantOutbound: { limit: 1, windowMs: 3_600_000 }, pinConnections: false };
    const sink = memorySink();
    sink.saved.set('outbound', [{ key: 'acme', windowStart: 0, used: 1 }]);
    const limits = new PlatformLimits(config, () => 2 * 3_600_000);
    limits.persistTo(sink, { setTimer: fakeTimer().setTimer });
    expect(await spend(limits, 'acme', 'outbound', 1)).toBe(true);
  });

  test('damaged saved rows cannot take budget that was not spent', async () => {
    const config = { tenantOutbound: { limit: 5, windowMs: 3_600_000 }, pinConnections: false };
    const sink = memorySink();
    sink.saved.set('outbound', [
      { key: 'a', windowStart: 900_000, used: -4 },
      { key: 'b', windowStart: 9_999_999_999, used: 3 }, // starts in the future
      { key: 'c', windowStart: 900_000.5, used: 3 },
      { key: 'd', windowStart: 900_000, used: 1_000_000 }, // more than the limit: held to it
    ]);
    const limits = new PlatformLimits(config, () => 1_000_000);
    limits.persistTo(sink, { setTimer: fakeTimer().setTimer });
    for (const key of ['a', 'b', 'c']) expect(await spend(limits, key, 'outbound', 5)).toBe(true);
    expect(await spend(limits, 'd', 'outbound', 1)).toBe(false);
  });

  test('writes only when something was spent, and only on the timer: the write rate is bounded', async () => {
    const sink = memorySink();
    const limits = new PlatformLimits({
      tenantOutbound: { limit: 1000, windowMs: 3_600_000 },
      pinConnections: false,
    });
    const timer = fakeTimer();
    limits.persistTo(sink, { setTimer: timer.setTimer });
    for (let i = 0; i < 500; i += 1) await spend(limits, 'acme', 'outbound', 1);
    expect(sink.writes()).toBe(0); // nothing is written per spend
    timer.ticks[0]?.();
    expect(sink.writes()).toBe(1);
    timer.ticks[0]?.();
    timer.ticks[0]?.();
    expect(sink.writes()).toBe(1); // nothing changed: nothing written
    await spend(limits, 'acme', 'outbound', 1);
    timer.ticks[0]?.();
    expect(sink.writes()).toBe(2);
    expect(sink.saved.get('outbound')?.[0]?.used).toBe(501);
  });

  test('a failed save is reported and tried again, and does not break spending', async () => {
    const sink = memorySink();
    let fail = true;
    const original = sink.saveBudgetCounters;
    sink.saveBudgetCounters = (name, rows) => {
      if (fail) throw new Error('disk full: /secret/path');
      original(name, rows);
    };
    const errors: unknown[] = [];
    const limits = new PlatformLimits({
      tenantOutbound: { limit: 10, windowMs: 3_600_000 },
      pinConnections: false,
    });
    const timer = fakeTimer();
    limits.persistTo(sink, { setTimer: timer.setTimer, onError: (error) => errors.push(error) });
    await spend(limits, 'acme', 'outbound', 1);
    timer.ticks[0]?.();
    expect(errors).toHaveLength(1);
    fail = false;
    timer.ticks[0]?.();
    expect(sink.saved.get('outbound')).toEqual([expect.objectContaining({ key: 'acme', used: 1 })]);
  });

  test('a store that cannot be read at start is reported, and the limits still work', async () => {
    const errors: unknown[] = [];
    const limits = new PlatformLimits({
      tenantOutbound: { limit: 1, windowMs: 3_600_000 },
      pinConnections: false,
    });
    limits.persistTo(
      {
        saveBudgetCounters: () => undefined,
        loadBudgetCounters: () => {
          throw new Error('broken');
        },
      },
      { setTimer: fakeTimer().setTimer, onError: (error) => errors.push(error) },
    );
    expect(errors).toHaveLength(1);
    expect(await spend(limits, 'acme', 'outbound', 1)).toBe(true);
  });
});
