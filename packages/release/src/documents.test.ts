import {
  type Evidence,
  emptyEvidence,
  makeExample,
  proofGrid,
  provedIn,
  type ReleaseItem,
} from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { buildDocuments, md, type PackInput, packHash } from './documents.js';

const e1 = makeExample('CLAIM-1-E1', 'a policy holder', 'they submit a claim', 'it is recorded');
const e2 = makeExample('CLAIM-1-E2', 'a claim form', 'the photo cannot be read', 'they are asked again');
const environments = ['test', 'pre-production'];
const ev = (over: Partial<Evidence>): Evidence => ({
  exampleId: e1.id,
  exampleHash: e1.hash,
  result: 'passed',
  kind: 'automated',
  environment: 'pre-production',
  flag: 'on',
  at: '2026-11-20T10:00:00.000Z',
  commit: 'abcdef1',
  ...over,
});
const evidence = {
  ...emptyEvidence('CLAIM-1'),
  entries: [
    ev({}),
    ev({
      exampleId: e2.id,
      exampleHash: e2.hash,
      kind: 'person',
      by: 'Ana *Lima*',
      commit: undefined,
      note: 'By hand <b>on staging</b>.',
    }),
  ],
  system: [
    {
      environment: 'pre-production',
      flag: 'off' as const,
      result: 'passed' as const,
      kind: 'automated' as const,
      at: '2026-11-20T11:00:00.000Z',
      tests: 120,
      failed: 0,
    },
  ],
  runs: [
    {
      at: '2026-11-20T10:00:00.000Z',
      environment: 'pre-production',
      flag: 'on' as const,
      commit: 'abcdef1',
      tests: 124,
      tagged: 4,
      untagged: 120,
      failedUntagged: 0,
      unknown: ['CLAIM-1-E9'],
    },
  ],
};
const item = (over: Partial<ReleaseItem>): ReleaseItem => ({
  key: 'CLAIM-1',
  kind: 'slice',
  title: 'Claim for one item',
  url: null,
  stage: 'ready-for-release',
  sliceKey: null,
  feature: 'Claims online',
  dark: false,
  darkTasks: [],
  group: 'proved',
  reason: 'Proved in pre-production: 2 of 2 examples with the flag on, and the system with it off.',
  proved: provedIn([e1, e2], evidence, 'pre-production', 'all-or-nothing'),
  rung: null,
  mismatch: null,
  ...over,
});
const input = (over: Partial<PackInput> = {}): PackInput => ({
  version: { id: 'v1', name: '2026.11 Claims', released: false, releaseDate: null, description: '' },
  flagLevel: 'all-or-nothing',
  proveIn: 'pre-production',
  environments,
  darkLabel: 'dark',
  items: [
    item({}),
    item({
      key: 'CLAIM-2',
      title: 'Claim <script>alert(1)</script> | for *several* items',
      group: 'attention',
      reason: 'Not dark, and not proved in pre-production.',
      proved: null,
      feature: null,
    }),
    item({
      key: 'CLAIM-3',
      title: 'Automatic approval',
      group: 'dark',
      dark: true,
      reason: 'Carries the dark label.',
      proved: null,
    }),
  ],
  slices: [
    {
      key: 'CLAIM-1',
      title: 'Claim for one item',
      intent: 'A policy holder can claim for one lost item online. More detail follows here.',
      examples: 2,
      hashes: { [e1.id]: e1.hash, [e2.id]: e2.hash },
      evidence,
      grid: proofGrid([e1, e2], evidence, environments),
    },
    {
      key: 'CLAIM-2',
      title: 'Claim <script>alert(1)</script> | for *several* items',
      intent: '',
      examples: 0,
      hashes: {},
      evidence: null,
      grid: [],
    },
  ],
  defects: {
    fixed: [
      {
        key: 'CLAIM-90',
        title: 'Total is wrong',
        url: null,
        stage: 'ready-for-release',
        priority: 'High',
        urgent: true,
      },
    ],
    open: [],
    deferred: [
      {
        key: 'CLAIM-91',
        title: 'Slow on old phones',
        url: null,
        stage: 'backlog',
        priority: 'Low',
        urgent: false,
      },
    ],
    deferredNotListed: 3,
    known: true,
  },
  changes: {
    state: 'read',
    pullRequests: [
      {
        repo: 'insurer/claims-service',
        number: 42,
        title: 'Record a claim [CLAIM-11] <img>',
        mergeCommitSha: 'c'.repeat(40),
        tickets: ['CLAIM-11'],
        url: 'https://github.com/insurer/claims-service/pull/42',
      },
    ],
    comparisons: [
      {
        repo: 'insurer/claims-service',
        base: 'v1.2.0',
        head: 'v1.3.0',
        result: {
          commits: [{ sha: 'a'.repeat(40), title: 'Record a claim', author: 'Ada' }],
          total: 1,
          truncated: false,
        },
      },
    ],
    notes: [],
  },
  notes: [],
  ...over,
});

test('text from a ticket is escaped: nothing in it can start markup where the document is pasted', () => {
  expect(md('a <b> *c* [x](y) `z` | #h\nnext & more')).toBe(
    'a \\<b\\> \\*c\\* \\[x\\]\\(y\\) \\`z\\` \\| \\#h next &amp; more',
  );
  const docs = buildDocuments(input());
  for (const text of Object.values(docs)) {
    // Every angle bracket that came from a ticket is escaped: none opens a tag.
    expect(text).not.toMatch(/(?<!\\)</);
    expect(text).not.toContain('\u2014');
  }
});

test('the change log lists the merged pull requests linked to the release, and the commits between the refs it names', () => {
  const { changeLog } = buildDocuments(input());
  expect(changeLog).toContain('# Technical change log: 2026.11 Claims');
  expect(changeLog).toContain('insurer/claims-service');
  expect(changeLog).toMatch(/#42 .*merge commit ccccccc.*CLAIM-11/);
  expect(changeLog).toMatch(/v1\.2\.0.*v1\.3\.0/);
  expect(changeLog).toContain('aaaaaaa Record a claim');
});

test('with no source control the change log says so, and invents nothing', () => {
  const { changeLog } = buildDocuments(input({ changes: { state: 'not-configured' } }));
  expect(changeLog).toMatch(/Source control is not configured/);
  expect(changeLog).not.toContain('#42');
  const off = buildDocuments(input({ changes: { state: 'unavailable' } })).changeLog;
  expect(off).toMatch(/could not be reached/);
});

test('release notes: one line for each proved slice, by feature; nothing dark and nothing unproved', () => {
  const { releaseNotes } = buildDocuments(input());
  expect(releaseNotes).toContain('## Claims online');
  expect(releaseNotes).toContain('Claim for one item');
  expect(releaseNotes).toContain('A policy holder can claim for one lost item online.');
  expect(releaseNotes).not.toContain('More detail follows');
  expect(releaseNotes).not.toContain('Automatic approval');
  expect(releaseNotes).not.toContain('several');
  const none = buildDocuments(input({ items: [item({ group: 'attention' })] })).releaseNotes;
  expect(none).toMatch(/Nothing in this release is proved/);
});

test('the test summary: scope by environment, runs, people by name, defects, and what is not proved and why', () => {
  const { testSummary } = buildDocuments(input());
  expect(testSummary).toMatch(/\| CLAIM-1 .*\| 0 of 2 \| 2 of 2 \|/);
  expect(testSummary).toMatch(/CLAIM-2 .*n\/a: no acceptance examples/);
  expect(testSummary).toMatch(
    /124 tests, 4 naming an example of the slice, 120 naming none \(0 of those failed\)/,
  );
  expect(testSummary).toContain('CLAIM-1-E9');
  expect(testSummary).toMatch(/CLAIM-1-E2 in pre-production.*passed.*Ana \\\*Lima\\\*/);
  expect(testSummary).toMatch(/With the flag off in pre-production: passed/);
  expect(testSummary).toMatch(/CLAIM-90.*Total is wrong/);
  expect(testSummary).toMatch(/CLAIM-91.*Slow on old phones/);
  expect(testSummary).toMatch(/3 more/);
  expect(testSummary).toMatch(/CLAIM-2.*Not dark, and not proved/);
  // Where defects cannot be read, that is said: an empty list would read as "none".
  const unknown = buildDocuments(
    input({ defects: { fixed: [], open: [], deferred: [], deferredNotListed: 0, known: false } }),
  ).testSummary;
  expect(unknown).toMatch(/n\/a: the tracker is not set up to read defects/);
});

test('a proof made against wording an example no longer has is listed as void, never as a pass', () => {
  const base = input();
  const first = base.slices[0] as PackInput['slices'][number];
  // E2 has been reworded since Ana proved it by hand.
  const reworded = {
    ...first,
    hashes: { [e1.id]: e1.hash, [e2.id]: 'ffffffffffff' },
    grid: proofGrid([e1, { id: e2.id, hash: 'ffffffffffff' }], evidence, environments),
  };
  const { testSummary } = buildDocuments(input({ slices: [reworded] }));
  expect(testSummary).toMatch(/CLAIM-1-E2 in pre-production.*void: the example has changed since.*Ana/);
  expect(testSummary).not.toMatch(/CLAIM-1-E2 in pre-production \(flag on\): passed/);
  expect(testSummary).toMatch(/\| CLAIM-1 .*\| 0 of 2 \| 1 of 2 \|/);
});

test('the hash is of the documents and the tickets: the same pack hashes the same, and any change changes it', () => {
  const base = input();
  const tickets = ['CLAIM-2', 'CLAIM-1', 'CLAIM-3'];
  const hash = packHash(base.version, tickets, buildDocuments(base));
  expect(hash).toMatch(/^[0-9a-f]{64}$/);
  expect(packHash(base.version, [...tickets].reverse(), buildDocuments(input()))).toBe(hash);
  // A ticket joins.
  expect(packHash(base.version, [...tickets, 'CLAIM-4'], buildDocuments(base))).not.toBe(hash);
  // Evidence changes.
  const failing = { ...evidence, entries: [ev({ result: 'failed' }), ...evidence.entries.slice(1)] };
  const changed = input({
    slices: [
      {
        ...(base.slices[0] as PackInput['slices'][number]),
        evidence: failing,
        grid: proofGrid([e1, e2], failing, environments),
      },
    ],
  });
  expect(packHash(base.version, tickets, buildDocuments(changed))).not.toBe(hash);
});
