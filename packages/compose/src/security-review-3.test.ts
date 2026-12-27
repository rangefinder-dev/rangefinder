import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { normaliseIssuer, oidcClientKey } from './identity-clash.js';
import { FilePlatformAuditLog } from './platform-audit.js';

/**
 * Findings of the third security review (docs/design/multi-tenancy.md, "Security review 3"):
 * what a tenant admin or a signed-up stranger could still do after the changes since the second.
 */

const same = (a: string, b: string) => expect(normaliseIssuer(a)).toBe(normaliseIssuer(b));

test('an issuer with a trailing dot on the host is the issuer without it (DNS treats them as one name)', () => {
  same('https://idp.example./tenant', 'https://idp.example/tenant');
  same('https://IDP.Example.:443/tenant/', 'https://idp.example/tenant');
});

test('an issuer with a letter or digit written as %XX is the issuer written plainly', () => {
  same('https://idp.example/%74enant', 'https://idp.example/tenant');
  same('https://idp.example/t%65nant-%31', 'https://idp.example/tenant-1');
  // A reserved character written as %XX is not the plain one, and stays different.
  expect(normaliseIssuer('https://idp.example/a%2Fb')).not.toBe(normaliseIssuer('https://idp.example/a/b'));
});

test('repeated slashes in the path of an issuer do not make a different issuer', () => {
  same('https://idp.example//tenant', 'https://idp.example/tenant');
  same('https://idp.example/a//b/', 'https://idp.example/a/b');
});

test('a client id in full-width letters, or with invisible characters, is the same client id', () => {
  const key = (clientId: string) => oidcClientKey({ kind: 'oidc', issuer: 'https://idp.example', clientId });
  expect(key('ａｂｃ-1')).toBe(key('abc-1'));
  expect(key('abc\u200b-1')).toBe(key('abc-1'));
  expect(key('abc\u00ad-1')).toBe(key('abc-1'));
  expect(key('abc-2')).not.toBe(key('abc-1'));
});

test('a prune does not write through a link left at its temporary file name', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-audit-link-'));
  const path = join(dir, 'platform-audit.jsonl');
  const victim = join(dir, 'victim.txt');
  writeFileSync(victim, 'keep me\n');
  let at = new Date('2026-01-01T00:00:00Z');
  const log = new FilePlatformAuditLog(path, { now: () => at, retentionDays: 30, pruneEveryMs: 1 });
  const entry = { by: { name: 'Pat', email: 'pat@platform.example' }, action: 'platform.signed-in' as const };
  // Written, then thirty-one days pass: the first entry is old and a prune is due.
  return log.record(entry).then(async () => {
    symlinkSync(victim, `${path}.pruning`);
    at = new Date('2026-02-05T00:00:00Z');
    await log.prune();
    expect(readFileSync(victim, 'utf8')).toBe('keep me\n');
    expect(existsSync(`${path}.pruning`)).toBe(false);
    expect((await log.list()).length).toBe(0);
  });
});
