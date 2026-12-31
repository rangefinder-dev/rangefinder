import { readFileSync } from 'node:fs';
import { AUDIT_ACTION_NAMES } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { auditCatalog } from './audit-catalog.js';
import {
  AuditStreamSchema,
  auditPolicyOf,
  retentionProblem,
  SHARED_AUDIT_TERMS,
  SINGLE_TENANT_AUDIT_TERMS,
  streamProblem,
} from './audit-log.js';
import { PLATFORM_AUDIT_ACTIONS } from './platform-audit.js';
import { platformLimitsFromFile } from './platform-config.js';

const stream = (url: string) => AuditStreamSchema.parse({ enabled: true, kind: 'webhook', url });

test('the catalog lists every tenant action and every platform action, each once', () => {
  const all = auditCatalog();
  expect(all.filter((one) => one.scope === 'tenant').map((one) => one.action)).toEqual([
    ...AUDIT_ACTION_NAMES,
  ]);
  expect(all.filter((one) => one.scope === 'platform').map((one) => one.action)).toEqual([
    ...PLATFORM_AUDIT_ACTIONS,
  ]);
  expect(new Set(all.map((one) => one.action)).size).toBe(all.length);
  for (const one of all) expect(one.summary.length).toBeGreaterThan(10);
});

test('a destination is https at a host name, never an address, a login, a query or the OTLP kind', () => {
  expect(() => stream('http://siem.example.com/a')).toThrow();
  expect(() => stream('https://10.0.0.5/a')).toThrow();
  expect(() => stream('https://localhost/a')).toThrow();
  expect(() => stream('https://user:pw@siem.example.com/a')).toThrow();
  expect(() => stream('https://siem.example.com/a?token=1')).toThrow();
  expect(() =>
    AuditStreamSchema.parse({ enabled: true, kind: 'otlp', url: 'https://siem.example.com' }),
  ).toThrow();
  expect(stream('https://siem.example.com/a').url).toBe('https://siem.example.com/a');
});

test('retention is the setting held to the platform, and never below a week', () => {
  expect(auditPolicyOf({}, SINGLE_TENANT_AUDIT_TERMS)).toMatchObject({
    retentionDays: 365,
    setDays: null,
    cappedByPlatform: false,
  });
  const terms = { ...SHARED_AUDIT_TERMS, defaultRetentionDays: 90, maxRetentionDays: 180 };
  expect(auditPolicyOf({}, terms).retentionDays).toBe(90);
  expect(auditPolicyOf({ auditLog: { retentionDays: 400 } }, terms)).toMatchObject({
    retentionDays: 180,
    cappedByPlatform: true,
  });
  expect(retentionProblem(400, terms)).toMatch(/at most 180 days/);
  expect(retentionProblem(180, terms)).toBeNull();
});

test('a destination is allowed only where the platform allows it, and at its hosts', () => {
  const where = stream('https://siem.example.com/a');
  expect(streamProblem(where, SHARED_AUDIT_TERMS)).toMatch(/not allowed/);
  expect(streamProblem(where, SINGLE_TENANT_AUDIT_TERMS)).toBeNull();
  const only = { ...SINGLE_TENANT_AUDIT_TERMS, allowedHosts: ['logs.example.com'] };
  expect(streamProblem(where, only)).toMatch(/host/);
  expect(streamProblem(stream('https://logs.example.com/a'), only)).toBeNull();
  expect(streamProblem(null, SHARED_AUDIT_TERMS)).toBeNull();
});

test('the platform file sets the terms, and a default above the longest gives way to it', () => {
  const none = platformLimitsFromFile(undefined);
  expect(none.auditTerms()).toEqual(SHARED_AUDIT_TERMS);
  const set = platformLimitsFromFile({
    auditRetentionDays: 800,
    maxAuditRetentionDays: 500,
    tenantAuditStreamAllowed: true,
    tenantAuditStreamHosts: ['logs.example.com'],
  });
  expect(set.auditTerms()).toEqual({
    defaultRetentionDays: 500,
    maxRetentionDays: 500,
    streamAllowed: true,
    allowedHosts: ['logs.example.com'],
  });
});

test('every action there is, and every limit field, is in the audit log doc', () => {
  const doc = readFileSync(new URL('../../../docs/audit-log.md', import.meta.url), 'utf8');
  for (const one of auditCatalog().filter((entry) => entry.scope === 'tenant')) {
    expect(doc, one.action).toContain(`\`${one.action}\``);
  }
  for (const field of [
    'auditRetentionDays',
    'maxAuditRetentionDays',
    'tenantAuditStreamAllowed',
    'tenantAuditStreamHosts',
  ]) {
    expect(doc, field).toContain(field);
  }
  const multi = readFileSync(new URL('../../../docs/operations-multi-tenant.md', import.meta.url), 'utf8');
  for (const field of [
    'auditRetentionDays',
    'maxAuditRetentionDays',
    'tenantAuditStreamAllowed',
    'tenantAuditStreamHosts',
  ]) {
    expect(multi, field).toContain(field);
  }
});
