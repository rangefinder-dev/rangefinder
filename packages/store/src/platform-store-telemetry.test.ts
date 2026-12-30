import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { openPlatformStore, type PlatformStore, type TelemetryExporterSetting } from './platform-store.js';
import { newKey, readKey } from './seal.js';

let dir: string;
let opened: PlatformStore[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rf-platform-telemetry-'));
});
afterEach(() => {
  for (const store of opened) store.close();
  opened = [];
});
const key = readKey(newKey(), 'K');
const open = (path = join(dir, 'platform.db')) => {
  const store = openPlatformStore({ path, key });
  opened.push(store);
  return store;
};
const tenant = (id: string) => ({
  id,
  name: id,
  hosts: [`${id}.rf.example`],
  config: '{}',
  passEnv: [],
  storePath: null,
  legacySessionsUntil: null,
});
const setting = (over: Partial<TelemetryExporterSetting> = {}): TelemetryExporterSetting => ({
  id: 'platform',
  kind: 'platform',
  enabled: true,
  endpointHost: 'collector.example.test:4318',
  sampling: 0.1,
  signals: { metrics: true, traces: true, logs: false },
  setBy: 'config file',
  setAt: '2026-12-30T00:00:00.000Z',
  ...over,
});
const delta = {
  sent: 4,
  dropped: 1,
  failed: 2,
  attributesDropped: 3,
  lastStatus: 'ok' as const,
  lastAt: '2026-12-30T00:01:00.000Z',
};

describe('the telemetry exporters in the platform store', () => {
  test('a new file has none, and the table is part of the schema', () => {
    expect(open().telemetryExporters()).toEqual([]);
  });

  test('a setting is kept across a reopen; counters add up; a new setting keeps them', () => {
    const path = join(dir, 'platform.db');
    const first = open(path);
    first.insert(tenant('acme'), null);
    expect(first.setTelemetryExporter(setting())).toBe(true);
    expect(
      first.setTelemetryExporter(setting({ id: 'acme', kind: 'tenant', setBy: 'ada@example.com' })),
    ).toBe(true);
    expect(first.addTelemetryCounters('acme', delta)).toBe(true);
    expect(first.addTelemetryCounters('acme', delta)).toBe(true);
    // Setting it again (a new sampling) does not lose what was counted.
    expect(
      first.setTelemetryExporter(
        setting({ id: 'acme', kind: 'tenant', sampling: 0.5, setBy: 'bo@example.com' }),
      ),
    ).toBe(true);
    first.close();
    const rows = open(path).telemetryExporters();
    expect(rows.map((row) => [row.id, row.kind])).toEqual([
      ['platform', 'platform'],
      ['acme', 'tenant'],
    ]);
    expect(rows[1]).toMatchObject({
      sampling: 0.5,
      setBy: 'bo@example.com',
      sent: 8,
      dropped: 2,
      failed: 4,
      attributesDropped: 6,
      lastStatus: 'ok',
      suspended: false,
    });
    expect(rows[0]?.signals).toEqual({ metrics: true, traces: true, logs: false });
  });

  test('a tenant that does not exist has no row; counters for an unknown id change nothing', () => {
    const store = open();
    expect(store.setTelemetryExporter(setting({ id: 'nobody', kind: 'tenant' }))).toBe(false);
    expect(store.addTelemetryCounters('nobody', delta)).toBe(false);
    expect(store.suspendTelemetryExporter('nobody', true, 'ada@example.com')).toBe(false);
    expect(store.removeTelemetryExporter('nobody')).toBe(false);
  });

  test('negative or odd counter changes are not subtracted', () => {
    const store = open();
    store.setTelemetryExporter(setting());
    store.addTelemetryCounters('platform', { ...delta, sent: -5, dropped: Number.NaN, failed: 2.9 });
    expect(store.telemetryExporters()[0]).toMatchObject({ sent: 0, dropped: 0, failed: 2 });
  });

  test('the kill switch is kept with who and when, and lifted', () => {
    const store = open();
    store.insert(tenant('acme'), null);
    store.setTelemetryExporter(setting({ id: 'acme', kind: 'tenant' }));
    expect(store.suspendTelemetryExporter('acme', true, 'ada@example.com')).toBe(true);
    expect(store.telemetryExporters()[0]).toMatchObject({ suspended: true, suspendedBy: 'ada@example.com' });
    expect(store.telemetryExporters()[0]?.suspendedAt).not.toBeNull();
    store.suspendTelemetryExporter('acme', false, 'ada@example.com');
    expect(store.telemetryExporters()[0]).toMatchObject({
      suspended: false,
      suspendedBy: null,
      suspendedAt: null,
    });
  });

  test('a purged tenant takes its exporter with it, the platform row stays', () => {
    const store = open();
    store.insert(tenant('acme'), null);
    store.setTelemetryExporter(setting());
    store.setTelemetryExporter(setting({ id: 'acme', kind: 'tenant' }));
    store.setDeleted('acme', true);
    expect(store.purge('acme')).toBe(true);
    expect(store.telemetryExporters().map((row) => row.id)).toEqual(['platform']);
  });

  test('a file made before the table existed is upgraded without losing a tenant', () => {
    const path = join(dir, 'platform.db');
    const first = open(path);
    first.insert(tenant('acme'), null);
    first.close();
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(path);
    db.exec('DROP TABLE telemetry_exporters');
    db.exec('DELETE FROM migrations WHERE version >= 8');
    db.close();
    const upgraded = open(path);
    expect(upgraded.list().map((one) => one.id)).toEqual(['acme']);
    expect(upgraded.setTelemetryExporter(setting())).toBe(true);
  });

  test('what is stored is a host, not an address with a path or a header', () => {
    const store = open();
    store.setTelemetryExporter(setting({ endpointHost: 'collector.example.test:4318' }));
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const columns = new DatabaseSync(join(dir, 'platform.db'))
      .prepare('PRAGMA table_info(telemetry_exporters)')
      .all()
      .map((c) => String(c.name));
    expect(columns).not.toContain('endpoint');
    expect(columns).not.toContain('headers');
  });
});
