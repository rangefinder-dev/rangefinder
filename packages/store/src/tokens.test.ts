import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { newKey, readKey } from './seal.js';
import { openMemoryStore } from './sqlite-store.js';
import { MAX_TOKENS, StoreError } from './store.js';

const ada = { name: 'Ada', email: 'ada@example.com' };
const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');
const open = () => openMemoryStore({ key: readKey(newKey(), 'K'), schemas: new Map() });
const sample = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind: 'api' as const,
  label: `label ${id}`,
  scopes: ['read:slices'],
  hash: hashOf(`secret-${id}`),
  expiresAt: '2030-01-01T00:00:00.000Z',
  ratePerMinute: 60,
  cidrs: [] as string[],
  ...extra,
});

test('a token is kept by its hash, found by it, and listed without any secret', () => {
  const store = open();
  const made = store.tokens.create(sample('abcdef123456', { cidrs: ['203.0.113.0/24'] }), ada);
  expect(made).toMatchObject({
    id: 'abcdef123456',
    kind: 'api',
    scopes: ['read:slices'],
    cidrs: ['203.0.113.0/24'],
    createdBy: ada,
    firstUsedAt: null,
    revokedAt: null,
  });
  expect(store.tokens.find(hashOf('secret-abcdef123456'))?.id).toBe('abcdef123456');
  expect(store.tokens.find(hashOf('another'))).toBeNull();
  expect(store.tokens.find('not a hash')).toBeNull();
  expect(JSON.stringify(store.tokens.list())).not.toContain('secret-abcdef123456');
  expect(JSON.stringify(store.tokens.list())).not.toContain(hashOf('secret-abcdef123456'));
  store.close();
});

test('the history says a token was made, first used and revoked, and never holds more than its id, label and scopes', () => {
  const store = open();
  store.tokens.create(sample('abcdef123456'), ada);
  expect(store.tokens.markUsed('abcdef123456', '2027-01-01T00:00:00.000Z')).toEqual({ first: true });
  expect(store.tokens.markUsed('abcdef123456', '2027-01-01T00:05:00.000Z')).toEqual({ first: false });
  expect(store.tokens.markUsed('nosuchtoken00', '2027-01-01T00:05:00.000Z')).toEqual({ first: false });
  const token = store.tokens.list()[0];
  expect(token?.firstUsedAt).toBe('2027-01-01T00:00:00.000Z');
  expect(token?.lastUsedAt).toBe('2027-01-01T00:05:00.000Z');
  expect(store.tokens.revoke('abcdef123456', ada, '2027-02-01T00:00:00.000Z')).toBe(true);
  expect(store.tokens.revoke('abcdef123456', ada)).toBe(false);
  expect(store.tokens.list()[0]).toMatchObject({ revokedAt: '2027-02-01T00:00:00.000Z', revokedBy: ada });
  const history = store.audit.page({ limit: 50 }).rows.filter((row) => row.action.startsWith('token.'));
  expect(history.map((row) => row.action).sort()).toEqual([
    'token.created',
    'token.first-used',
    'token.revoked',
  ]);
  for (const row of history) {
    expect(row.target).toBe('abcdef123456');
    expect(JSON.stringify(row)).not.toContain('secret-abcdef123456');
    expect(JSON.stringify(row)).not.toContain(hashOf('secret-abcdef123456'));
  }
  expect(store.audit.verify().ok).toBe(true);
  store.close();
});

test('active tokens are counted by kind, leaving out revoked and expired ones', () => {
  const store = open();
  store.tokens.create(sample('aaaaaaaaaaaa'), ada);
  store.tokens.create(sample('bbbbbbbbbbbb', { expiresAt: '2026-06-01T00:00:00.000Z' }), ada);
  store.tokens.create(sample('cccccccccccc'), ada);
  store.tokens.create(sample('dddddddddddd', { kind: 'scim', scopes: ['scim:provision'] }), ada);
  store.tokens.revoke('cccccccccccc', ada);
  expect(store.tokens.countActive('api', '2026-12-31T00:00:00.000Z')).toBe(2 - 1 + 0);
  expect(store.tokens.countActive('scim', '2026-12-31T00:00:00.000Z')).toBe(1);
  store.close();
});

test('what is not a token is refused, and the store holds a bounded number', () => {
  const store = open();
  expect(() => store.tokens.create(sample('abcdef123456', { hash: 'short' }), ada)).toThrow(StoreError);
  expect(() => store.tokens.create(sample('x'), ada)).toThrow(StoreError);
  expect(() => store.tokens.create(sample('abcdef123456', { label: '  ' }), ada)).toThrow(StoreError);
  expect(() =>
    store.tokens.create(sample('abcdef123456', { cidrs: Array(21).fill('10.0.0.0/8') }), ada),
  ).toThrow(StoreError);
  store.tokens.create(sample('abcdef123456'), ada);
  // The same hash twice is two rows for one secret: refused.
  expect(() =>
    store.tokens.create(sample('abcdef654321', { hash: hashOf('secret-abcdef123456') }), ada),
  ).toThrow();
  for (let i = 1; i < MAX_TOKENS; i += 1) {
    store.tokens.create(sample(`t${String(i).padStart(11, '0')}`), ada);
  }
  expect(() => store.tokens.create(sample('zzzzzzzzzzzz'), ada)).toThrow(/at most/);
  store.close();
});
