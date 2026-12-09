import {
  type Evidence,
  emptyEvidence,
  makeExample,
  proofGrid,
  provedIn,
  type ReleaseItem,
  type SliceEvidence,
} from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import {
  buildDocuments,
  documentHash,
  md,
  type PackInput,
  type PackSlice,
  packHash,
  releaseNotesFor,
} from './documents.js';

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
  tests: 2,
  ...over,
});
const byAna = (over: Partial<Evidence> = {}): Evidence =>
  ev({
    exampleId: e2.id,
    exampleHash: e2.hash,
    kind: 'person',
    by: 'Ana *Lima*',
    commit: undefined,
    tests: undefined,
    note: 'By hand <b>on staging</b>.',
    ...over,
  });
const evidence: SliceEvidence = {
  ...emptyEvidence('CLAIM-1'),
  entries: [ev({}), byAna()],
  system: [
    {
      environment: 'pre-production',
      flag: 'off',
      result: 'passed',
      kind: 'automated',
      at: '2026-11-20T11:00:00.000Z',
      commit: 'abcdef1',
      tests: 120,
      failed: 0,
      skipped: 3,
    },
  ],
  runs: [
    {
      at: '2026-11-20T10:00:00.000Z',
      environment: 'pre-production',
      flag: 'on',
      commit: 'abcdef1',
      tests: 124,
      tagged: 4,
      untagged: 120,
      failedUntagged: 0,
      skipped: 1,
      wholeSuite: true,
      unknown: ['CLAIM-1-E9'],
      oldWording: ['CLAIM-1-E2'],
    },
  ],
};
const sliceOf = (held: SliceEvidence | null, over: Partial<PackSlice> = {}): PackSlice => ({
  key: 'CLAIM-1',
  title: 'Claim for one item',
  intent: 'A policy holder can claim for one lost item online. More detail follows here.',
  examples: 2,
  hashes: { [e1.id]: e1.hash, [e2.id]: e2.hash },
  evidence: held,
  grid: proofGrid([e1, e2], held, environments, 'all-or-nothing'),
  proved: provedIn([e1, e2], held, 'pre-production', 'all-or-nothing'),
  ...over,
});
const item = (over: Partial<ReleaseItem>): ReleaseItem => ({
  key: 'CLAIM-1',
  kind: 'slice',
  title: 'Claim for one item',
  url: null,
  stage: 'proved',
  sliceKey: null,
  feature: 'Claims online',
  dark: false,
  darkTasks: [],
  group: 'proved',
  reason:
    'Evidence complete in pre-production: 2 of 2 examples with the flag on, and the system with it off.',
  proved: provedIn([e1, e2], evidence, 'pre-production', 'all-or-nothing'),
  rung: 'everyone',
  audience: null,
  mismatch: null,
  merged: { state: 'merged', why: '' },
  ...over,
});
const hostile =
  'Claim <script>alert(1)</script> | for *several* items, see https://evil.example/x www.evil.example @admin';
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
      title: hostile,
      group: 'attention',
      reason: 'Not dark, and evidence not complete in pre-production.',
      proved: null,
      feature: null,
      rung: null,
    }),
    item({
      key: 'CLAIM-3',
      title: 'Automatic approval',
      group: 'dark',
      dark: true,
      reason: 'Carries the dark label.',
      proved: null,
      rung: 'off',
    }),
  ],
  slices: [
    sliceOf(evidence),
    sliceOf(null, {
      key: 'CLAIM-2',
      title: hostile,
      intent: '',
      examples: 0,
      hashes: {},
      grid: [],
      proved: provedIn([], null, 'pre-production', 'all-or-nothing'),
    }),
  ],
  defects: {
    fixed: [
      {
        key: 'CLAIM-90',
        title: 'Total is wrong',
        url: null,
        stage: 'proved',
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
        url: null,
      },
    ],
    comparisons: [
      {
        repo: 'insurer/claims-service',
        base: 'v1.2.0',
        head: 'v1.3.0',
        result: {
          commits: [{ sha: 'a'.repeat(40), title: 'Record a claim', author: 'Ada' }],
          total: 3,
          truncated: true,
        },
      },
      { repo: 'insurer/ios-app', base: 'v1', head: 'v2', result: 'unavailable' },
    ],
    notes: ['2 more compare lines were not read: at most 5 are.'],
  },
  notes: [],
  ...over,
});

test('text from a ticket is only ever text: no markup, no link, no mention where the document is pasted', () => {
  expect(md('a <b> *c* [x](y) `z` | #h\nnext & more')).toBe(
    'a \\<b\\> \\*c\\* \\[x\\]\\(y\\) \\`z\\` \\| \\#h next &amp; more',
  );
  // A bare address, a www name and an at-name would be made links or mentions by many renderers.
  expect(
    md('see https://evil.example/x and HTTP://x.example, www.evil.example, mail a@b.example, @admin'),
  ).toBe(
    'see https\\://evil.example/x and HTTP\\://x.example, www\\.evil.example, mail a\\@b.example, \\@admin',
  );
  const docs = buildDocuments(input());
  for (const text of Object.values(docs)) {
    expect(text).not.toMatch(/(?<!\\)</);
    expect(text).not.toMatch(/https:\/\/evil/);
    expect(text).not.toMatch(/(?<!\\)@admin/);
    expect(text).not.toMatch(/(?<!\\)www\.evil/);
    expect(text).not.toContain('\u2014');
  }
});

test('the change log lists the merged pull requests, the commits between the refs, and says what it could not list', () => {
  const { changeLog } = buildDocuments(input());
  expect(changeLog).toContain('# Technical change log: 2026.11 Claims');
  expect(changeLog).toMatch(/#42 .*merge commit ccccccc.*CLAIM-11/);
  expect(changeLog).toMatch(/v1\.2\.0.*v1\.3\.0/);
  expect(changeLog).toContain('aaaaaaa Record a claim');
  // Commits that are not listed are said, with how many.
  expect(changeLog).toMatch(/2 more commits are not listed/);
  // One comparison that could not be made costs that comparison, not the log.
  expect(changeLog).toMatch(/insurer\/ios-app.*\n\n.*could not be reached/);
  expect(changeLog).toMatch(/2 more compare lines were not read/);
});

test('with no source control the change log says so, and invents nothing', () => {
  expect(buildDocuments(input({ changes: { state: 'not-configured' } })).changeLog).toMatch(
    /Source control is not configured/,
  );
  expect(buildDocuments(input({ changes: { state: 'unavailable' } })).changeLog).toMatch(
    /could not be reached/,
  );
});

test('release notes list only proved slices switched on for everyone; the rest are proved, not yet switched on', () => {
  const { releaseNotes } = buildDocuments(input());
  expect(releaseNotes).toMatch(
    /## Claims online\n\n- \*\*Claim for one item\*\* \(CLAIM-1\): A policy holder can claim for one lost item online\./,
  );
  expect(releaseNotes).not.toContain('More detail follows');
  expect(releaseNotes).not.toContain('Automatic approval');
  expect(releaseNotes).not.toContain('several');
  expect(releaseNotes).not.toMatch(/not yet switched on/);

  const pilot = buildDocuments(
    input({ items: [item({ rung: 'group', audience: 'Pilot: 200 holders' })] }),
  ).releaseNotes;
  expect(pilot).toMatch(/Nothing in this release has complete evidence and is switched on for everyone yet/);
  expect(pilot).toMatch(
    /## Proved, not yet switched on\n\n.*\n\n- \*\*Claim for one item\*\* \(CLAIM-1\): on for a group \(Pilot: 200 holders\)/,
  );
  expect(buildDocuments(input({ items: [item({ rung: null })] })).releaseNotes).toMatch(
    /\(CLAIM-1\): no flag step is recorded/,
  );
  // With no flag at all, proved is released.
  expect(buildDocuments(input({ flagLevel: 'none', items: [item({ rung: null })] })).releaseNotes).toMatch(
    /## Claims online/,
  );
});

test('the test summary lists every result by example, every run it drew on, and the flag-off run with its numbers', () => {
  const { testSummary } = buildDocuments(input());
  expect(testSummary).toMatch(/\| CLAIM-1 .*\| 0 of 2 \| 2 of 2 \|/);
  expect(testSummary).toMatch(/CLAIM-2 .*n\/a: no acceptance examples/);
  // Per example, not only counts.
  expect(testSummary).toMatch(
    /- CLAIM-1-E1 in pre-production: passed\n {2}- run abcdef1 on 2026-11-20, flag on: passed \(2 tests\)/,
  );
  expect(testSummary).toMatch(
    /- CLAIM-1-E2 in pre-production: passed\n {2}- Ana \\\*Lima\\\* on 2026-11-20, flag on: passed\. By hand \\<b\\>on staging\\<\/b\\>\./,
  );
  // Every run drawn on.
  expect(testSummary).toMatch(
    /## Runs drawn on\n\n- CLAIM-1, 2026-11-20 in pre-production, flag on, commit abcdef1, declared as the whole suite: 124 tests, 4 naming an example of the slice, 120 naming none \(0 of those failed\), 1 skipped\./,
  );
  expect(testSummary).toContain('CLAIM-1-E9');
  expect(testSummary).toMatch(/named with the hash of wording they no longer have: CLAIM-1-E2/);
  // The flag-off claim, with its numbers beside it.
  expect(testSummary).toMatch(
    /CLAIM-1 in pre-production: passed, by a run of commit abcdef1 on 2026-11-20: 120 tests, 0 failed outside the slice's examples, 3 skipped/,
  );
  expect(testSummary).toMatch(/CLAIM-90.*Total is wrong/);
  expect(testSummary).toMatch(/CLAIM-91.*Slow on old phones/);
  expect(testSummary).toMatch(/3 more/);
  expect(testSummary).toMatch(/## Needs attention\n\n- CLAIM-2 .*Not dark, and evidence not complete/);
  const unknown = buildDocuments(
    input({ defects: { fixed: [], open: [], deferred: [], deferredNotListed: 0, known: false } }),
  ).testSummary;
  expect(unknown).toMatch(/n\/a: the tracker is not set up to read defects/);
});

test('a failure after a pass, a disagreement and an override are each said as that, never as a plain pass', () => {
  const failing: SliceEvidence = {
    ...evidence,
    entries: [
      ev({ result: 'failed', at: '2026-11-21T10:00:00.000Z', passedAt: '2026-11-20T10:00:00.000Z' }),
      byAna({ at: '2026-11-19T10:00:00.000Z' }),
      ev({ exampleId: e2.id, exampleHash: e2.hash, result: 'failed', at: '2026-11-20T09:00:00.000Z' }),
    ],
  };
  const summary = buildDocuments(input({ slices: [sliceOf(failing)] })).testSummary;
  expect(summary).toMatch(
    /- CLAIM-1-E1 in pre-production: FAILED since it passed\n {2}- run abcdef1 on 2026-11-21, flag on: failed \(2 tests\); it had passed on 2026-11-20/,
  );
  expect(summary).toMatch(/- CLAIM-1-E2 in pre-production: a run and a person DISAGREE/);
  expect(summary).toMatch(/\| CLAIM-1 .*\| 0 of 2 \| 0 of 2 \|/);

  const overridden: SliceEvidence = {
    ...evidence,
    entries: [
      ev({}),
      ev({ exampleId: e2.id, exampleHash: e2.hash, result: 'failed', at: '2026-11-20T09:00:00.000Z' }),
      byAna({ override: true, note: 'Fixture is stale.', at: '2026-11-20T12:00:00.000Z' }),
    ],
    system: [
      { ...(evidence.system[0] as SliceEvidence['system'][number]), result: 'failed', failed: 2 },
      {
        environment: 'pre-production',
        flag: 'off',
        result: 'passed',
        kind: 'person',
        at: '2026-11-20T13:00:00.000Z',
        by: 'Ana Lima',
        override: true,
        note: 'Two known flakes.',
      },
    ],
  };
  const over = buildDocuments(input({ slices: [sliceOf(overridden)] })).testSummary;
  expect(over).toMatch(/- CLAIM-1-E2 in pre-production: passed by a person's OVERRIDE of a failing run/);
  expect(over).toMatch(
    /Ana \\\*Lima\\\* on 2026-11-20, flag on: passed, as an OVERRIDE of the failing run, because: Fixture is stale\./,
  );
  expect(over).toMatch(
    /CLAIM-1 in pre-production: passed, as an OVERRIDE of the failing run, by Ana Lima on 2026-11-20, because: Two known flakes\./,
  );
  expect(over).toMatch(/CLAIM-1 in pre-production: failed, by a run of commit abcdef1/);
});

test('a result for wording the example no longer has, or whose test is not shown to fit it, is said as that', () => {
  const stale: SliceEvidence = {
    ...evidence,
    entries: [ev({ unconfirmed: true }), byAna({ exampleHash: 'ffffffffffff' })],
  };
  const summary = buildDocuments(input({ slices: [sliceOf(stale)] })).testSummary;
  expect(summary).toMatch(
    /- CLAIM-1-E1 in pre-production: evidence not complete: the test is not shown to have changed with the wording\n {2}- run abcdef1.*passed \(2 tests\); the test is not shown to have changed with the wording/,
  );
  expect(summary).toMatch(
    /- CLAIM-1-E2 in pre-production: VOID: the example has changed since\n {2}- Ana.*void: for wording the example no longer has \(recorded as passed\)/,
  );
  const confirmed: SliceEvidence = {
    ...evidence,
    entries: [ev({ unconfirmed: true, confirmedBy: 'Bo Chen', confirmedAt: '2026-11-22T00:00:00.000Z' })],
  };
  expect(buildDocuments(input({ slices: [sliceOf(confirmed)] })).testSummary).toMatch(
    /confirmed by Bo Chen on 2026-11-22 that the test still fits the wording/,
  );
});

test('the hash covers the documents, the tickets, each flag state and whether the release is marked released', () => {
  const base = input();
  const tickets = ['CLAIM-2', 'CLAIM-1', 'CLAIM-3'];
  const flags: Array<[string, string | null]> = [
    ['CLAIM-1', 'everyone'],
    ['CLAIM-3', 'off'],
  ];
  const hash = packHash(base.version, tickets, flags, buildDocuments(base));
  expect(hash).toMatch(/^[0-9a-f]{64}$/);
  expect(packHash(base.version, [...tickets].reverse(), [...flags].reverse(), buildDocuments(input()))).toBe(
    hash,
  );
  expect(packHash(base.version, [...tickets, 'CLAIM-4'], flags, buildDocuments(base))).not.toBe(hash);
  expect(
    packHash(
      base.version,
      tickets,
      [
        ['CLAIM-1', 'everyone'],
        ['CLAIM-3', 'testers'],
      ],
      buildDocuments(base),
    ),
  ).not.toBe(hash);
  expect(packHash({ ...base.version, released: true }, tickets, flags, buildDocuments(base))).not.toBe(hash);
  const failing = { ...evidence, entries: [ev({ result: 'failed' }), ...evidence.entries.slice(1)] };
  expect(
    packHash(base.version, tickets, flags, buildDocuments(input({ slices: [sliceOf(failing)] }))),
  ).not.toBe(hash);
});

// Documents by subject: the change log and the test summary are of a DEPLOYMENT; release notes
// are of a RELEASE. Each is identified by its own subject, so a decision on one is not undone by
// a change to another.

test('a release has release notes of its own: what its slices let users do, named for the release, and out only once its flag is', () => {
  const pack = input();
  const notes = releaseNotesFor(pack, { name: 'Claims pilot', out: true }, ['CLAIM-1', 'CLAIM-2']);
  expect(notes.startsWith('# Release notes: Claims pilot\n')).toBe(true);
  expect(notes).toContain('**Claim for one item** (CLAIM-1)');
  // Not a slice of this release.
  expect(notes).not.toContain('CLAIM-3');
  // The slice's own flag does not decide it: the release flag does.
  const waiting = releaseNotesFor(pack, { name: 'Claims pilot', out: false }, ['CLAIM-1']);
  expect(waiting).toContain(
    'Nothing in this release has complete evidence and is switched on for customers yet.',
  );
  expect(waiting).toContain('## Proved, not yet switched on');
});

test('the hash of a document goes by its own subject, not by the pack it was drawn in', () => {
  const log = (text: string, id = 'v1') =>
    documentHash({ kind: 'deployment', id, name: '2026.11' }, 'change-log', ['CLAIM-1', 'CLAIM-6'], text);
  expect(log('a')).toMatch(/^[0-9a-f]{64}$/);
  expect(log('a')).toBe(log('a'));
  expect(log('a')).not.toBe(log('b'));
  expect(log('a')).not.toBe(log('a', 'v2'));
  // Tickets in any order.
  expect(
    documentHash(
      { kind: 'deployment', id: 'v1', name: '2026.11' },
      'change-log',
      ['CLAIM-6', 'CLAIM-1'],
      'a',
    ),
  ).toBe(log('a'));
  // The same words for a release are another document.
  expect(
    documentHash(
      { kind: 'release', id: 'v1', name: '2026.11' },
      'release-notes',
      ['CLAIM-1', 'CLAIM-6'],
      'a',
    ),
  ).not.toBe(log('a'));
});
