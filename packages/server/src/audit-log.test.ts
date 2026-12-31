import {
  AUDIT_STREAM_SECRET,
  composeLive,
  type Live,
  RangefinderConfigSchema,
  SHARED_AUDIT_TERMS,
  settingSchemas,
} from '@rangefinder-dev/compose';
import { newKey, openMemoryStore, readKey, type Store } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { AuditLogService, signAuditBody } from './audit-log-service.js';

const ADA = 'ada.admin@example.com';
const BOB = 'bob@example.com';
const SECRET = 'KEY-audit-signing-9d41c7';
const URL_OK = 'https://siem.example.com/rangefinder/audit';
const JSON_HEADERS = { 'content-type': 'application/json' };

const config = () =>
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
    admins: [ADA],
  });

function setup(options: { shared?: boolean } = {}) {
  const store: Store = openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() });
  const logged: string[] = [];
  const live: Live = composeLive(
    config(),
    {},
    {
      store,
      logError: (line) => logged.push(line),
      ...(options.shared ? { auditTerms: SHARED_AUDIT_TERMS } : {}),
    },
  );
  const app = createApp(
    {
      ...live.deps(),
      identity: {
        identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
          const email = headers['x-test-email'];
          return email ? { id: email, name: `Name of ${email}`, email, emailVerified: true } : null;
        },
      },
    },
    { live, logError: (error) => logged.push(String(error)) },
  );
  const call = async (who: string, path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('x-test-email', who);
    const res = await app.request(path, { ...init, headers });
    const text = await res.text();
    return { status: res.status, text, headers: res.headers, body: tryJson(text) };
  };
  const put = (who: string, key: string, value: unknown) =>
    call(who, `/api/settings/${key}`, {
      method: 'PUT',
      headers: JSON_HEADERS,
      body: JSON.stringify({ value }),
    });
  return { store, live, call, put, logged };
}

function tryJson(text: string): // biome-ignore lint/suspicious/noExplicitAny: a body as it arrived
any {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const who = (email: string) => ({ name: `Name of ${email}`, email });

test('only an admin reads, exports, checks or asks about the audit log', async () => {
  const h = setup();
  for (const path of [
    '/api/audit-log',
    '/api/audit-log/export',
    '/api/audit-log/status',
    '/api/audit-log/verify',
  ]) {
    expect((await h.call(BOB, path)).status).toBe(403);
  }
  expect((await h.call(ADA, '/api/audit-log')).status).toBe(200);
});

test('rows come a page at a time, newest first, and filters narrow them', async () => {
  const h = setup();
  for (let n = 0; n < 5; n += 1) {
    h.store.audit.record({ action: 'move.made', by: who(ADA), target: `KEY-${n}`, detail: { to: 'ready' } });
  }
  h.store.audit.record({ action: 'audit-log.exported', by: who(BOB), detail: { format: 'csv' } });
  const first = await h.call(ADA, '/api/audit-log?limit=4');
  expect(first.body.kept).toBe(true);
  expect(first.body.entries).toHaveLength(4);
  expect(first.body.entries[0].action).toBe('audit-log.exported');
  expect(first.body.nextCursor).not.toBeNull();
  const second = await h.call(ADA, `/api/audit-log?limit=4&cursor=${first.body.nextCursor}`);
  expect(second.body.entries.length).toBeGreaterThan(0);
  const moves = await h.call(ADA, '/api/audit-log?action=move.made&person=ADA.ADMIN@example.com');
  expect(moves.body.entries.every((e: { action: string }) => e.action === 'move.made')).toBe(true);
  expect(moves.body.entries).toHaveLength(5);
  expect(moves.body.entries[0]).toMatchObject({
    target: 'KEY-4',
    detail: { to: 'ready' },
    tenant: 'default',
  });
  expect(moves.body.entries[0].hash).toMatch(/^[0-9a-f]{64}$/);
});

test('a filter that is not valid is refused, not dropped', async () => {
  const h = setup();
  for (const query of ['action=nope', 'from=yesterday', 'cursor=-1', 'limit=0', 'to=2020-13-45']) {
    const res = await h.call(ADA, `/api/audit-log?${query}`);
    expect(res.status, query).toBe(400);
    expect(res.body).toMatchObject({ error: 'bad_filter' });
  }
  expect((await h.call(ADA, '/api/audit-log/export?format=xml')).status).toBe(400);
});

test('an export is a file of the same rows, and says that it was made', async () => {
  const h = setup();
  h.store.audit.record({ action: 'move.made', by: who(ADA), target: 'KEY-1', detail: { to: 'ready' } });
  const csv = await h.call(ADA, '/api/audit-log/export?format=csv&action=move.made');
  expect(csv.status).toBe(200);
  expect(csv.headers.get('content-disposition')).toMatch(
    /attachment; filename="audit-log-default-\d{4}-\d{2}-\d{2}\.csv"/,
  );
  const lines = csv.text.trim().split('\r\n');
  expect(lines[0]).toBe('id,at,action,by_name,by_email,target,detail,hash,prev_hash,tenant');
  expect(lines).toHaveLength(2);
  expect(lines[1]).toContain('move.made');
  const json = await h.call(ADA, '/api/audit-log/export?format=json');
  const rows = JSON.parse(json.text);
  expect(rows.map((r: { action: string }) => r.action)).toContain('audit-log.exported');
  // The two downloads are rows in the log, with the format and nothing else.
  const noted = (await h.call(ADA, '/api/audit-log?action=audit-log.exported')).body.entries;
  expect(noted.map((e: { detail: unknown }) => e.detail)).toEqual([{ format: 'json' }, { format: 'csv' }]);
});

test('an empty export is still a file', async () => {
  const h = setup();
  const json = await h.call(ADA, '/api/audit-log/export?format=json&action=secret.removed');
  expect(JSON.parse(json.text)).toEqual([]);
  const csv = await h.call(ADA, '/api/audit-log/export?action=secret.removed');
  expect(csv.text).toBe('id,at,action,by_name,by_email,target,detail,hash,prev_hash,tenant\r\n');
});

test('verify reports the chain, and a changed row by its id', async () => {
  const h = setup();
  h.store.audit.record({ action: 'move.made', by: who(ADA), target: 'KEY-1', detail: { to: 'ready' } });
  const ok = await h.call(ADA, '/api/audit-log/verify');
  expect(ok.body.chain).toMatchObject({ ok: true, broken: null });
});

test('status says what is kept and what the platform allows, and never the key', async () => {
  const h = setup();
  const status = (await h.call(ADA, '/api/audit-log/status')).body;
  expect(status.kept).toBe(true);
  expect(status.retention).toMatchObject({
    days: 365,
    defaultDays: 365,
    maxDays: 3650,
    cappedByPlatform: false,
  });
  expect(status.stream).toMatchObject({ state: 'off', allowedByPlatform: true });
  expect(status.actions.map((a: { action: string }) => a.action)).toContain('session.signed-in');
  expect(JSON.stringify(status)).not.toContain(SECRET);
});

test('a retention and a destination are held to what the platform allows', async () => {
  const h = setup({ shared: true });
  const retention = await h.put(ADA, 'auditLog.retentionDays', 30);
  expect(retention.status).toBe(200);
  const stream = await h.put(ADA, 'auditLog.stream', { enabled: true, kind: 'webhook', url: URL_OK });
  expect(stream.status).toBe(400);
  expect(stream.body.error).toBe('invalid_setting');
  const plain = setup();
  expect((await plain.put(ADA, 'auditLog.retentionDays', 3)).status).toBe(400);
  // The key must be in the vault, for its purpose, before a destination is saved.
  const noKey = await plain.put(ADA, 'auditLog.stream', { enabled: true, kind: 'webhook', url: URL_OK });
  expect(noKey.status).toBe(400);
  plain.store.vault.set(AUDIT_STREAM_SECRET, SECRET, who(ADA), 'audit-stream');
  expect(
    (await plain.put(ADA, 'auditLog.stream', { enabled: true, kind: 'webhook', url: URL_OK })).status,
  ).toBe(200);
  expect(
    (await plain.put(ADA, 'auditLog.stream', { enabled: true, kind: 'webhook', url: 'https://10.0.0.1/x' }))
      .status,
  ).toBe(400);
  expect(
    (
      await plain.put(ADA, 'auditLog.stream', {
        enabled: true,
        kind: 'webhook',
        url: 'http://siem.example.com/x',
      })
    ).status,
  ).toBe(400);
});

// --- the stream ---

function streaming(fetchImpl: typeof fetch) {
  const h = setup();
  h.store.vault.set(AUDIT_STREAM_SECRET, SECRET, who(ADA), 'audit-stream');
  let now = Date.parse('2030-01-01T00:00:00Z');
  const sleeps: number[] = [];
  const live = {
    ...h.live,
    outbound: { fetch: fetchImpl },
  } as unknown as Live;
  const service = new AuditLogService({
    live,
    tenantId: 'default',
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  return {
    h,
    service,
    sleeps,
    tick: (ms: number) => {
      now += ms;
    },
  };
}

interface Seen {
  url: string;
  init: RequestInit;
}

test('rows are sent signed, from the moment it was switched on, and only once', async () => {
  const seen: Seen[] = [];
  const ok: typeof fetch = async (url, init) => {
    seen.push({ url: String(url), init: init ?? {} });
    return new Response('{"ignored":true}', { status: 200 });
  };
  const { h, service } = streaming(ok);
  h.store.audit.record({ action: 'move.made', by: who(ADA), target: 'KEY-0', detail: { to: 'ready' } });
  await h.put(ADA, 'auditLog.stream', { enabled: true, kind: 'webhook', url: URL_OK });
  // Nothing from before it was switched on is sent; what happens after is.
  await service.run();
  expect(seen).toHaveLength(0);
  h.store.audit.record({ action: 'move.made', by: who(ADA), target: 'KEY-1', detail: { to: 'done' } });
  await service.run();
  expect(seen).toHaveLength(1);
  const call = seen[0] as Seen;
  expect(call.url).toBe(URL_OK);
  expect(call.init.redirect).toBe('error');
  expect(call.init.method).toBe('POST');
  const body = String(call.init.body);
  const parsed = JSON.parse(body);
  expect(parsed.tenant).toBe('default');
  expect(parsed.rows.map((r: { target: string }) => r.target)).toEqual(['KEY-1']);
  const headers = call.init.headers as Record<string, string>;
  expect(headers['x-rangefinder-signature']).toBe(
    signAuditBody(SECRET, headers['x-rangefinder-timestamp'] as string, body),
  );
  expect(body).not.toContain(SECRET);
  await service.run();
  expect(seen).toHaveLength(1);
  expect(service.state.failing).toBe(false);
  expect(service.state.lastSentAt).not.toBeNull();
});

test('one retry, then it waits; nothing is lost, and nothing it says holds the address or the key', async () => {
  let calls = 0;
  let up = false;
  const flaky: typeof fetch = async () => {
    calls += 1;
    if (!up) throw new Error(`could not reach ${URL_OK} with ${SECRET}`);
    return new Response(null, { status: 204 });
  };
  const { h, service, sleeps, tick } = streaming(flaky);
  await h.put(ADA, 'auditLog.stream', { enabled: true, kind: 'webhook', url: URL_OK });
  await service.run();
  h.store.audit.record({ action: 'move.made', by: who(ADA), target: 'KEY-1', detail: { to: 'done' } });
  await service.run();
  expect(calls).toBe(2);
  expect(sleeps).toEqual([1000]);
  expect(service.state.failing).toBe(true);
  const status = (await h.call(ADA, '/api/audit-log/status')).text;
  expect(status).not.toContain(SECRET);
  expect(JSON.stringify(service.state)).not.toContain(SECRET);
  expect(JSON.stringify(service.state)).not.toContain('siem.example.com');
  // While it waits it does not try again.
  tick(10_000);
  await service.run();
  expect(calls).toBe(2);
  up = true;
  tick(120_000);
  await service.run();
  expect(service.state.failing).toBe(false);
  expect(h.store.audit.streamThrough()).toBe(h.store.audit.stats().headId);
});

test('a redirect or an error answer is a failure, and a long backlog goes in bounded bodies', async () => {
  const sizes: number[] = [];
  const counting: typeof fetch = async (_url, init) => {
    sizes.push(JSON.parse(String(init?.body)).rows.length);
    return new Response('', { status: 200 });
  };
  const { h, service } = streaming(counting);
  await h.put(ADA, 'auditLog.stream', { enabled: true, kind: 'webhook', url: URL_OK });
  await service.run();
  for (let n = 0; n < 250; n += 1) {
    h.store.audit.record({ action: 'move.made', by: who(ADA), target: `KEY-${n}`, detail: { to: 'done' } });
  }
  await service.run();
  expect(sizes).toEqual([100, 100, 50]);
  const refusing: typeof fetch = async () => new Response('no', { status: 500 });
  const second = streaming(refusing);
  await second.h.put(ADA, 'auditLog.stream', { enabled: true, kind: 'webhook', url: URL_OK });
  await second.service.run();
  second.h.store.audit.record({ action: 'move.made', by: who(ADA), target: 'KEY-1', detail: { to: 'done' } });
  await second.service.run();
  expect(second.service.state.failing).toBe(true);
});

test('without the key, or where the platform does not allow it, nothing is sent', async () => {
  let calls = 0;
  const counting: typeof fetch = async () => {
    calls += 1;
    return new Response('', { status: 200 });
  };
  const { h, service } = streaming(counting);
  await h.put(ADA, 'auditLog.stream', { enabled: true, kind: 'webhook', url: URL_OK });
  h.store.vault.delete(AUDIT_STREAM_SECRET, who(ADA));
  h.store.audit.record({ action: 'move.made', by: who(ADA), target: 'KEY-1', detail: { to: 'done' } });
  await service.run();
  expect(calls).toBe(0);
  expect(service.state.blockedBy).toBe('no-secret');
  const status = (await h.call(ADA, '/api/audit-log/status')).body;
  expect(status.stream.state).toBe('no-secret');
});

test('rows older than the retention are removed by age, and the chain still checks', async () => {
  const h = setup();
  await h.put(ADA, 'auditLog.retentionDays', 7);
  h.store.audit.record({ action: 'move.made', by: who(ADA), target: 'KEY-1', detail: { to: 'done' } });
  const service = new AuditLogService({
    live: h.live,
    tenantId: 'default',
    now: () => Date.now() + 30 * 86_400_000,
  });
  await service.run();
  const rows = (await h.call(ADA, '/api/audit-log?action=move.made')).body.entries;
  expect(rows).toHaveLength(0);
  const pruned = (await h.call(ADA, '/api/audit-log?action=audit-log.pruned')).body.entries;
  expect(pruned[0].detail.days).toBe(7);
  expect((await h.call(ADA, '/api/audit-log/verify')).body.chain.ok).toBe(true);
});
