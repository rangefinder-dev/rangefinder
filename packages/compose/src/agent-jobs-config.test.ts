import { expect, test } from 'vitest';
import { RangefinderConfigSchema } from './config.js';

const base = {
  modules: { plan: true, review: false, boardSummary: false },
  tracker: { kind: 'memory' },
  identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
  store: { path: '/data/store.db', keyEnv: 'STORE_KEY' },
  documents: {
    kind: 'confluence',
    baseUrl: 'https://wiki.example.com',
    emailEnv: 'WIKI_EMAIL',
    tokenEnv: 'WIKI_TOKEN',
    allowedSpaces: ['ENG'],
  },
  plan: { draft: { checkouts: { web: '/work/web' } } },
};
const document = { name: 'Upload design', link: 'https://wiki.example.com/x', repos: ['web'] };
const parse = (over: Record<string, unknown>) => RangefinderConfigSchema.safeParse({ ...base, ...over });
const problems = (over: Record<string, unknown>): string[] => {
  const result = parse(over);
  return result.success
    ? []
    : result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
};

test('with nothing set, jobs have bounded defaults and nothing is scheduled', () => {
  const result = RangefinderConfigSchema.parse({ ...base, plan: undefined, documents: undefined });
  expect(result.agentJobs).toEqual({
    maxConcurrent: 2,
    maxActive: 10,
    retentionDays: 14,
    timeoutSeconds: 1800,
    paused: false,
    limits: { perPersonPerDay: 20, perDay: 100 },
  });
  expect(result.schedule.documentCheck).toBeUndefined();
});

test('the bounds on cost cannot be set past their ceilings', () => {
  for (const bad of [
    { maxConcurrent: 5 },
    { maxConcurrent: 0 },
    { maxActive: 101 },
    { retentionDays: 91 },
    { timeoutSeconds: 10 },
    { timeoutSeconds: 4000 },
    { limits: { perDay: 100_000 } },
    { unknown: true },
  ]) {
    expect(parse({ agentJobs: bad }).success, JSON.stringify(bad)).toBe(false);
  }
});

test('a scheduled document check needs documents to check, the documents backend, a store and checkouts', () => {
  const schedule = { documentCheck: { at: '02:00', timeZone: 'UTC' } };
  expect(problems({ schedule })).toEqual([
    'schedule.documentCheck: a scheduled document check needs agentJobs.documentCheck: which documents, and which repos',
  ]);
  const ok = { schedule, agentJobs: { documentCheck: { documents: [document] } } };
  expect(problems(ok)).toEqual([]);
  expect(parse(ok).success && parse(ok)).toMatchObject({
    data: { agentJobs: { documentCheck: { postProposals: false } } },
  });
  expect(problems({ ...ok, documents: undefined })[0]).toMatch(/through the `documents` backend/);
  expect(problems({ ...ok, store: undefined })[0]).toMatch(/needs a store/);
  expect(problems({ ...ok, plan: undefined })[0]).toMatch(/needs plan\.draft\.checkouts/);
  expect(
    problems({ ...ok, agentJobs: { documentCheck: { documents: [{ ...document, repos: ['api'] }] } } })[0],
  ).toMatch(/has no checkout in plan\.draft\.checkouts/);
});

test('each document has a name of its own, a plain repo, and a ticket that looks like one', () => {
  const two = { documentCheck: { documents: [document, document] } };
  expect(problems({ agentJobs: two })[0]).toMatch(/each document needs a name of its own/);
  const bad = (over: Record<string, unknown>) =>
    parse({ agentJobs: { documentCheck: { documents: [{ ...document, ...over }] } } }).success;
  expect(bad({ ticket: 'CLAIM-2' })).toBe(true);
  expect(bad({ ticket: 'not a ticket' })).toBe(false);
  expect(bad({ name: 'two\nlines' })).toBe(false);
  expect(bad({ repos: [] })).toBe(false);
  expect(bad({ extra: 'x' })).toBe(false);
});
