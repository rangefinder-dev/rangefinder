import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { FilePlatformAuditLog, InMemoryPlatformAuditLog, type PlatformAuditLog } from './platform-audit.js';

const by = { name: 'Pat Platform', email: 'pat@platform.example' };
const clock = () => new Date('2026-12-01T00:00:00Z');

function logs(): Array<[string, () => PlatformAuditLog]> {
  const dir = mkdtempSync(join(tmpdir(), 'rf-audit-'));
  return [
    ['in memory', () => new InMemoryPlatformAuditLog(clock)],
    ['in a file', () => new FilePlatformAuditLog(join(dir, 'nested', `${Math.random()}.jsonl`), clock)],
  ];
}

describe.each(logs())('the platform audit log, %s', (_name, make) => {
  test('records who did what to which tenant, and lists newest first', async () => {
    const log = make();
    await log.record({ by, action: 'tenant.created', tenant: 'acme' });
    await log.record({
      by,
      action: 'tenant.suspended',
      tenant: 'acme',
      detail: { reason: 'unpaid', hosts: 2 },
    });
    await log.record({ by, action: 'platform.signed-in' });
    const all = await log.list();
    expect(all.map((entry) => entry.action)).toEqual([
      'platform.signed-in',
      'tenant.suspended',
      'tenant.created',
    ]);
    expect(all.map((entry) => entry.id)).toEqual([3, 2, 1]);
    expect(all[0]).toMatchObject({ tenant: null, at: '2026-12-01T00:00:00.000Z', by });
    expect(all[1]?.detail).toEqual({ reason: 'unpaid', hosts: 2 });
  });

  test('can be asked for one tenant, one action, a few', async () => {
    const log = make();
    await log.record({ by, action: 'tenant.created', tenant: 'acme' });
    await log.record({ by, action: 'tenant.created', tenant: 'globex' });
    await log.record({ by, action: 'tenant.suspended', tenant: 'acme' });
    expect((await log.list({ tenant: 'acme' })).map((entry) => entry.action)).toEqual([
      'tenant.suspended',
      'tenant.created',
    ]);
    expect(await log.list({ action: 'tenant.created', limit: 1 })).toHaveLength(1);
  });

  test('refuses an entry that does not fit, and keeps nothing of it', async () => {
    const log = make();
    await expect(log.record({ by, action: 'tenant.exploded' as never, tenant: 'acme' })).rejects.toThrow();
    await expect(log.record({ by, action: 'tenant.created', tenant: 'Not A Tenant' })).rejects.toThrow();
    await expect(
      log.record({ by, action: 'tenant.created', tenant: 'acme', detail: { nested: { a: 1 } } as never }),
    ).rejects.toThrow();
    await expect(
      log.record({ by, action: 'tenant.created', tenant: 'acme', slices: ['CLAIM-1'] } as never),
    ).rejects.toThrow();
    expect(await log.list()).toEqual([]);
  });

  test('keeps a typed value to one short line', async () => {
    const log = make();
    await log.record({
      by: { name: 'Pat\nInjected', email: 'pat@platform.example' },
      action: 'tenant.renamed',
      tenant: 'acme',
      detail: { to: 'x'.repeat(500) },
    });
    const [entry] = await log.list();
    expect(entry?.by.name).toBe('Pat Injected');
    expect(entry?.detail.to).toHaveLength(200);
  });
});

describe('the file one', () => {
  test('is appended to, picks up where it left off, and skips a line it cannot read', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'rf-audit-')), 'audit.jsonl');
    await new FilePlatformAuditLog(path, clock).record({ by, action: 'tenant.created', tenant: 'acme' });
    writeFileSync(path, `${readFileSync(path, 'utf8')}{not json\n`);
    const again = new FilePlatformAuditLog(path, clock);
    const second = await again.record({ by, action: 'tenant.deleted', tenant: 'acme' });
    expect(second.id).toBe(2);
    expect((await again.list()).map((entry) => entry.id)).toEqual([2, 1]);
    expect(readFileSync(path, 'utf8').trim().split('\n')).toHaveLength(3);
  });

  test('says nothing of the path when it cannot write', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'rf-audit-')), 'dir');
    writeFileSync(path, 'a file, not a directory');
    const log = new FilePlatformAuditLog(join(path, 'audit.jsonl'), clock);
    await expect(log.record({ by, action: 'tenant.created', tenant: 'acme' })).rejects.toThrow(
      /could not be written/,
    );
    await expect(log.record({ by, action: 'tenant.created', tenant: 'acme' })).rejects.not.toThrow(path);
  });
});
