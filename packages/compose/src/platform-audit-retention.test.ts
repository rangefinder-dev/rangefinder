import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  AUDIT_CSV_HEADER,
  auditCsvRow,
  csvCell,
  FilePlatformAuditLog,
  InMemoryPlatformAuditLog,
  type PlatformAuditEntry,
  type PlatformAuditStore,
} from './platform-audit.js';

const by = { name: 'Pat Platform', email: 'pat@platform.example' };
const DAY = 86_400_000;

function clock(start = '2026-12-01T00:00:00Z') {
  let at = new Date(start).getTime();
  return {
    now: () => new Date(at),
    advance: (ms: number) => {
      at += ms;
    },
  };
}

const scratch = () => mkdtempSync(join(tmpdir(), 'rf-audit-ret-'));

async function collect(it: AsyncGenerator<PlatformAuditEntry>): Promise<PlatformAuditEntry[]> {
  const out: PlatformAuditEntry[] = [];
  for await (const entry of it) out.push(entry);
  return out;
}

async function fill(log: PlatformAuditStore, n: number): Promise<void> {
  for (let i = 0; i < n; i += 1) {
    await log.record({
      by,
      action: i % 3 === 0 ? 'tenant.created' : 'tenant.suspended',
      tenant: i % 2 === 0 ? 'acme' : 'globex',
      detail: { n: i },
    });
  }
}

const stores: Array<[string, (c: ReturnType<typeof clock>, days?: number) => PlatformAuditStore]> = [
  [
    'in memory',
    (c, days) => new InMemoryPlatformAuditLog(c.now, days === undefined ? {} : { retentionDays: days }),
  ],
  [
    'in a file',
    (c, days) =>
      new FilePlatformAuditLog(join(scratch(), 'a.jsonl'), {
        now: c.now,
        ...(days === undefined ? {} : { retentionDays: days }),
      }),
  ],
];

describe.each(stores)('paging, export and retention, %s', (_name, make) => {
  test('pages walk the whole log newest first, once each, and stop', async () => {
    const log = make(clock());
    await fill(log, 130);
    const seen: number[] = [];
    let cursor: number | undefined;
    let pages = 0;
    for (;;) {
      const page = await log.page({ limit: 50, ...(cursor ? { before: cursor } : {}) });
      pages += 1;
      expect(page.entries.length).toBeLessThanOrEqual(50);
      seen.push(...page.entries.map((entry) => entry.id));
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }
    expect(pages).toBe(3);
    expect(seen).toEqual(Array.from({ length: 130 }, (_v, i) => 130 - i));
  });

  test('a page is bounded whatever size is asked for, and a hostile size is made sane', async () => {
    const log = make(clock());
    await fill(log, 260);
    expect((await log.page({ limit: 100_000 })).entries).toHaveLength(200);
    expect((await log.page({ limit: 0 })).entries).toHaveLength(1);
    expect((await log.page({ limit: -5 })).entries).toHaveLength(1);
    expect((await log.page({ limit: Number.NaN })).entries).toHaveLength(50);
    expect((await log.page({ limit: Number.POSITIVE_INFINITY })).entries).toHaveLength(50);
    expect((await log.page({ before: 0 })).entries).toEqual([]);
    expect((await log.page({ before: 2 ** 52 })).entries).toHaveLength(50);
  });

  test('filters by tenant and by event type, with the cursor', async () => {
    const log = make(clock());
    await fill(log, 60);
    const created = await log.page({ tenant: 'acme', action: 'tenant.created', limit: 5 });
    expect(created.entries.every((e) => e.tenant === 'acme' && e.action === 'tenant.created')).toBe(true);
    expect(created.entries).toHaveLength(5);
    const rest = await log.page({
      tenant: 'acme',
      action: 'tenant.created',
      limit: 50,
      ...(created.nextCursor ? { before: created.nextCursor } : {}),
    });
    expect(rest.entries.every((e) => e.id < (created.nextCursor ?? 0))).toBe(true);
    expect(rest.nextCursor).toBeNull();
    expect(await log.page({ tenant: 'nobody' })).toEqual({ entries: [], nextCursor: null });
  });

  test('export gives every matching entry oldest first, and honours the filters', async () => {
    const log = make(clock());
    await fill(log, 40);
    const all = await collect(log.export());
    expect(all.map((e) => e.id)).toEqual(Array.from({ length: 40 }, (_v, i) => i + 1));
    const acme = await collect(log.export({ tenant: 'acme', action: 'tenant.suspended' }));
    expect(acme.length).toBeGreaterThan(0);
    expect(acme.every((e) => e.tenant === 'acme' && e.action === 'tenant.suspended')).toBe(true);
  });

  test('export can be stopped part way without reading on', async () => {
    const log = make(clock());
    await fill(log, 20);
    const it = log.export();
    expect((await it.next()).value?.id).toBe(1);
    expect((await it.return(undefined)).done).toBe(true);
  });

  test('prune removes only what is older than the retention, and says how many', async () => {
    const c = clock();
    const log = make(c, 30);
    await fill(log, 10);
    c.advance(20 * DAY);
    await fill(log, 5);
    c.advance(20 * DAY); // the first ten are now 40 days old, the last five 20
    expect(await log.prune()).toEqual({ removed: 10 });
    const left = await collect(log.export());
    expect(left.map((e) => e.id)).toEqual([11, 12, 13, 14, 15]);
    expect(await log.prune()).toEqual({ removed: 0 });
  });

  test('entry numbers never repeat, even when every entry was removed', async () => {
    const c = clock();
    const log = make(c, 1);
    await fill(log, 3);
    c.advance(2 * DAY);
    expect((await log.prune()).removed).toBe(3);
    expect(await collect(log.export())).toEqual([]);
    const next = await log.record({ by, action: 'platform.signed-in' });
    expect(next.id).toBe(4);
  });

  test('retention 0 keeps everything for ever', async () => {
    const c = clock();
    const log = make(c, 0);
    await fill(log, 4);
    c.advance(10_000 * DAY);
    expect(await log.prune()).toEqual({ removed: 0 });
    expect((await log.stats()).entries).toBe(4);
    expect((await log.stats()).retentionDays).toBe(0);
  });

  test('stats say how many, how old and how long kept', async () => {
    const c = clock();
    const log = make(c, 90);
    expect(await log.stats()).toMatchObject({
      entries: 0,
      oldestAt: null,
      newestAt: null,
      retentionDays: 90,
    });
    await fill(log, 2);
    c.advance(DAY);
    await fill(log, 1);
    const stats = await log.stats();
    expect(stats).toMatchObject({
      entries: 3,
      oldestAt: '2026-12-01T00:00:00.000Z',
      newestAt: '2026-12-02T00:00:00.000Z',
      retentionDays: 90,
    });
  });
});

describe('the file log under load and damage', () => {
  test('a populated log: pages and export read it without holding it, and prune keeps the newest', async () => {
    const c = clock();
    const path = join(scratch(), 'big.jsonl');
    const log = new FilePlatformAuditLog(path, { now: c.now, retentionDays: 30, pruneEveryMs: 10 * DAY });
    // 6000 entries, written directly (fast), 100 a day for 60 days.
    const lines: string[] = [];
    const start = new Date('2026-10-01T00:00:00Z').getTime();
    for (let i = 1; i <= 6000; i += 1) {
      lines.push(
        JSON.stringify({
          id: i,
          at: new Date(start + Math.floor((i - 1) / 100) * DAY).toISOString(),
          by,
          action: 'tenant.created',
          tenant: 'acme',
          detail: { n: i },
        }),
      );
    }
    writeFileSync(path, `${lines.join('\n')}\n`);
    c.advance(new Date('2026-11-30T12:00:00Z').getTime() - c.now().getTime());
    expect((await log.stats()).entries).toBe(6000);
    const first = await log.page({ limit: 200 });
    expect(first.entries[0]?.id).toBe(6000);
    expect(first.nextCursor).toBe(5801);
    let count = 0;
    for await (const _entry of log.export()) count += 1;
    expect(count).toBe(6000);
    const { removed } = await log.prune();
    expect(removed).toBeGreaterThan(0);
    const kept = await collect(log.export());
    expect(kept.length + removed).toBe(6000);
    expect(kept[kept.length - 1]?.id).toBe(6000);
    const oldest = kept[0];
    expect(Date.parse(oldest?.at ?? '')).toBeGreaterThanOrEqual(c.now().getTime() - 30 * DAY);
    expect((await log.record({ by, action: 'platform.signed-in' })).id).toBe(6001);
  });

  test('a write prunes by itself, at most once in the interval', async () => {
    const c = clock();
    const path = join(scratch(), 'auto.jsonl');
    const log = new FilePlatformAuditLog(path, { now: c.now, retentionDays: 1, pruneEveryMs: 3_600_000 });
    await log.record({ by, action: 'platform.signed-in' });
    c.advance(2 * DAY);
    await log.record({ by, action: 'platform.signed-in' }); // due: prunes the first
    expect((await collect(log.export())).map((e) => e.id)).toEqual([2]);
    c.advance(2 * DAY);
    const third = await log.record({ by, action: 'platform.signed-in' });
    expect(third.id).toBe(3);
    // Prune was due again (two days later), so the second went.
    expect((await collect(log.export())).map((e) => e.id)).toEqual([3]);
    // Within the interval nothing is pruned.
    c.advance(1_000);
    await log.record({ by, action: 'platform.signed-in' });
    expect((await collect(log.export())).map((e) => e.id)).toEqual([3, 4]);
  });

  test('a failed prune leaves the log whole and does not fail the write', async () => {
    const c = clock();
    const path = join(scratch(), 'stuck.jsonl');
    const log = new FilePlatformAuditLog(path, { now: c.now, retentionDays: 1 });
    await log.record({ by, action: 'platform.signed-in' });
    c.advance(2 * DAY);
    mkdirSync(`${path}.pruning`); // the place the new file is built is taken
    const written = await log.record({ by, action: 'platform.signed-in' });
    expect(written.id).toBe(2);
    expect((await collect(log.export())).map((e) => e.id)).toEqual([1, 2]);
    await expect(log.prune()).rejects.toThrow('could not be pruned');
    expect((await collect(log.export())).map((e) => e.id)).toEqual([1, 2]);
  });

  test('a prune that stopped half way is simply done again: the old file is whole, the leftover is replaced', async () => {
    const c = clock();
    const path = join(scratch(), 'resume.jsonl');
    const log = new FilePlatformAuditLog(path, { now: c.now, retentionDays: 1, pruneEveryMs: 1000 * DAY });
    await fill(log, 3);
    c.advance(2 * DAY);
    await fill(log, 2);
    writeFileSync(`${path}.pruning`, '{"half":"written"'); // what a crash would leave
    expect((await collect(log.export())).length).toBe(5);
    expect(await log.prune()).toEqual({ removed: 3 });
    expect(existsSync(`${path}.pruning`)).toBe(false);
    expect((await collect(log.export())).map((e) => e.id)).toEqual([4, 5]);
  });

  test('torn, hand-edited and oversized lines are skipped on reading and removed by a prune', async () => {
    const c = clock();
    const path = join(scratch(), 'damaged.jsonl');
    const log = new FilePlatformAuditLog(path, { now: c.now, retentionDays: 1 });
    await fill(log, 2);
    appendFileSync(path, '{"id":3,"at":"2026-12-01T00:00:00.000Z","by":{"name":"x"\n'); // torn
    appendFileSync(path, 'null\n123\n"text"\n');
    appendFileSync(path, `${'a'.repeat(200_000)}\n`); // longer than an entry can be
    appendFileSync(
      path,
      `${JSON.stringify({ id: 9, at: 'x', action: 'tenant.exploded', by, tenant: null })}\n`,
    );
    expect((await collect(log.export())).map((e) => e.id)).toEqual([1, 2]);
    expect((await log.page()).entries.map((e) => e.id)).toEqual([2, 1]);
    c.advance(2 * DAY);
    const { removed } = await log.prune();
    expect(removed).toBeGreaterThanOrEqual(2);
    expect(statSync(path).size).toBeLessThan(200);
    // Numbers still go on from the highest seen.
    expect((await log.record({ by, action: 'platform.signed-in' })).id).toBe(3);
  });

  test('stats are cached for an unchanged file and fresh after a write', async () => {
    const path = join(scratch(), 'cache.jsonl');
    const log = new FilePlatformAuditLog(path, { now: clock().now });
    await fill(log, 3);
    expect((await log.stats()).entries).toBe(3);
    expect((await log.stats()).entries).toBe(3);
    await fill(log, 1);
    expect((await log.stats()).entries).toBe(4);
  });

  test('the old way of making a log, with a clock alone, still works', async () => {
    const c = clock();
    const log = new FilePlatformAuditLog(join(scratch(), 'old.jsonl'), c.now);
    expect((await log.record({ by, action: 'platform.signed-in' })).at).toBe('2026-12-01T00:00:00.000Z');
    expect((await log.stats()).retentionDays).toBe(365);
  });

  test('the file is private to its owner', async () => {
    const path = join(scratch(), 'mode.jsonl');
    const log = new FilePlatformAuditLog(path, { now: clock().now, retentionDays: 1 });
    await log.record({ by, action: 'platform.signed-in' });
    expect(statSync(path).mode & 0o077).toBe(0);
    expect(readFileSync(path, 'utf8').endsWith('\n')).toBe(true);
  });
});

describe('CSV', () => {
  test('a cell a spreadsheet would run as a formula is made text, and quotes and commas are kept', () => {
    expect(csvCell('=HYPERLINK("http://x","y")')).toBe(`"'=HYPERLINK(""http://x"",""y"")"`);
    expect(csvCell('+1')).toBe(`"'+1"`);
    expect(csvCell('-2')).toBe(`"'-2"`);
    expect(csvCell('@SUM(A1)')).toBe(`"'@SUM(A1)"`);
    expect(csvCell('\tcmd')).toBe(`"'\tcmd"`);
    expect(csvCell('Smith, Pat')).toBe('"Smith, Pat"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell(null)).toBe('');
    expect(csvCell(12)).toBe('12');
    expect(csvCell(true)).toBe('true');
  });

  test('a row is one line, whatever the person who signed in was called', async () => {
    const log = new InMemoryPlatformAuditLog(clock().now);
    const entry = await log.record({
      by: { name: "=cmd|' /C calc'!A1\nSecond line", email: 'e@x.example' },
      action: 'tenant.created',
      tenant: 'acme',
      detail: { note: '+1,2' },
    });
    const row = auditCsvRow(entry);
    expect(row.endsWith('\r\n')).toBe(true);
    expect(row.slice(0, -2)).not.toMatch(/[\r\n]/);
    expect(row).toContain(`"'=cmd`);
    expect(AUDIT_CSV_HEADER).toBe('id,at,by_name,by_email,action,tenant,detail\r\n');
  });
});
