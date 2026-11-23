import { fileURLToPath } from 'node:url';
import {
  InMemorySourceControl,
  InMemoryTracker,
  type SeedPullRequest,
  type TrackerSeed,
} from '@rangefinder-dev/adapter-memory';
import { type Deps, loadConfig } from '@rangefinder-dev/compose';
import {
  AUDIT_MAX_SLICES_SEARCHED,
  type AuditFinding,
  type AuditKind,
  type AuditReport,
  AuditReportSchema,
  type Slice,
  type Stage,
  type Task,
} from '@rangefinder-dev/core';
import {
  PortUnavailableError,
  type PullRequestMatchList,
  type PullRequestQuery,
  type SourceControl,
} from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { runAudit } from './audit.js';
import { auditCsv, auditMarkdown, csvCell, formatAuditText } from './audit-render.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const NOW = '2026-11-23T00:00:00.000Z';
const REPO = 'acme/claims';
/** Midnight, `n` days before NOW. */
const daysAgo = (n: number) => new Date(Date.parse(NOW) - n * 86_400_000).toISOString();

const slice = (key: string, stage: Stage, over: Partial<Slice> = {}): Slice => ({
  key,
  title: `Slice ${key}`,
  featureKey: 'CLAIM',
  stage,
  intent: '',
  intentBlocks: [],
  examples: [],
  owningTeam: 'claims',
  updatedAt: daysAgo(1),
  blockers: [],
  url: null,
  ...over,
});
const task = (key: string, sliceKey: string, stage: Stage, over: Partial<Task> = {}): Task => ({
  key,
  sliceKey,
  title: `Task ${key}`,
  stage,
  repo: REPO,
  blockers: [],
  url: null,
  ...over,
});
const pull = (
  number: number,
  title: string,
  state: 'open' | 'closed' | 'merged',
  updatedAt: string,
): SeedPullRequest => ({
  repo: REPO,
  number,
  title,
  body: '',
  author: 'ada',
  state,
  draft: false,
  baseRef: 'main',
  headRef: `branch-${number}`,
  headSha: 'a'.repeat(40),
  url: `https://example.com/${REPO}/pull/${number}`,
  updatedAt,
  files: [],
  issueComments: [],
  reviewComments: [],
});

const FEATURES = [{ key: 'CLAIM', title: 'Make a claim', url: null }];

interface World {
  slices: Slice[];
  tasks?: Task[];
  pulls?: SeedPullRequest[];
  /** `null` for none configured; left out, the seeded pull requests are served. */
  sourceControl?: SourceControl | null;
  audit?: Partial<Deps['config']['audit']>;
}

function deps(world: World): Pick<Deps, 'tracker' | 'sourceControl' | 'clock' | 'config'> {
  const seed: TrackerSeed = { features: FEATURES, slices: world.slices, tasks: world.tasks ?? [] };
  const config = loadConfig(DEMO);
  return {
    tracker: new InMemoryTracker(seed),
    sourceControl:
      world.sourceControl === undefined
        ? new InMemorySourceControl({
            account: 'rangefinder',
            repos: [{ repo: REPO, defaultBranch: 'main', files: {}, pullRequests: world.pulls ?? [] }],
          })
        : world.sourceControl,
    clock: { now: () => new Date(NOW) },
    config: { ...config, audit: { ...config.audit, ...world.audit } },
  };
}

const audit = (world: World, options: { team?: string | null; sourceControl?: boolean } = {}) =>
  runAudit(deps(world), { team: options.team ?? null, sourceControl: options.sourceControl ?? true });

const of = (report: AuditReport, kind: AuditKind): AuditFinding[] =>
  report.findings.filter((f) => f.kind === kind);
const keys = (report: AuditReport, kind: AuditKind): string[] => of(report, kind).map((f) => f.key);

// --- merged_but_open ---

test('merged_but_open: every pull request merged 14 days ago and the ticket still open', async () => {
  const report = await audit({
    slices: [slice('CLAIM-1', 'in-build')],
    tasks: [task('CLAIM-11', 'CLAIM-1', 'in-review')],
    pulls: [
      pull(7, 'CLAIM-1 the form', 'merged', daysAgo(20)),
      pull(8, 'CLAIM-11 the api', 'merged', daysAgo(14)),
    ],
  });
  expect(keys(report, 'merged_but_open')).toEqual(['CLAIM-1', 'CLAIM-11']);
  const [onSlice, onTask] = of(report, 'merged_but_open');
  expect(onSlice?.evidence).toContain('acme/claims #7');
  expect(onSlice?.evidence).toContain('acme/claims #8');
  expect(onSlice?.evidence).toContain(daysAgo(14).slice(0, 10));
  expect(onSlice?.suggestion).toMatch(/^Worth a look: .*finished/);
  // The task is only about the pull request that names it.
  expect(onTask?.evidence).not.toContain('#7');
  expect(onTask?.evidence).toContain('CLAIM-1');
  expect(onTask?.updatedAt).toBeNull();
  expect(report.counts.merged_but_open).toBe(2);
});

test('merged_but_open: a merge 13 days old is too recent to say anything', async () => {
  const report = await audit({
    slices: [slice('CLAIM-1', 'in-build')],
    pulls: [pull(7, 'CLAIM-1 the form', 'merged', daysAgo(13))],
    tasks: [task('CLAIM-11', 'CLAIM-1', 'in-build')],
  });
  expect(of(report, 'merged_but_open')).toEqual([]);
});

test('merged_but_open: an open pull request, or a ticket already ready for release, is not pointed out', async () => {
  const report = await audit({
    slices: [slice('CLAIM-1', 'in-build'), slice('CLAIM-2', 'ready-for-release')],
    tasks: [task('CLAIM-11', 'CLAIM-1', 'in-build'), task('CLAIM-21', 'CLAIM-2', 'released')],
    pulls: [
      pull(7, 'CLAIM-1 the form', 'merged', daysAgo(40)),
      pull(8, 'CLAIM-1 more', 'open', daysAgo(40)),
      pull(9, 'CLAIM-2 and CLAIM-21', 'merged', daysAgo(40)),
    ],
  });
  expect(of(report, 'merged_but_open')).toEqual([]);
});

test('merged_but_open: a pull request closed without merging is not evidence either way', async () => {
  const report = await audit({
    slices: [slice('CLAIM-1', 'in-build')],
    tasks: [task('CLAIM-11', 'CLAIM-1', 'in-build')],
    pulls: [
      pull(7, 'CLAIM-1 the form', 'merged', daysAgo(40)),
      pull(8, 'CLAIM-1 abandoned', 'closed', daysAgo(2)),
    ],
  });
  expect(keys(report, 'merged_but_open')).toEqual(['CLAIM-1']);
});

test('the merged threshold can be set in config', async () => {
  const report = await audit({
    slices: [slice('CLAIM-1', 'in-build')],
    tasks: [task('CLAIM-11', 'CLAIM-1', 'in-build')],
    pulls: [pull(7, 'CLAIM-1 the form', 'merged', daysAgo(5))],
    audit: { mergedButOpenDays: 5 },
  });
  expect(keys(report, 'merged_but_open')).toEqual(['CLAIM-1']);
  expect(report.searched.thresholds.mergedButOpenDays).toBe(5);
});

// --- no_activity ---

test('no_activity: not updated in 90 days, and 89 is not enough', async () => {
  const report = await audit({
    slices: [
      slice('CLAIM-1', 'ready', { updatedAt: daysAgo(90) }),
      slice('CLAIM-2', 'ready', { updatedAt: daysAgo(89) }),
      slice('CLAIM-3', 'ready', { updatedAt: null }),
    ],
  });
  expect(keys(report, 'no_activity')).toEqual(['CLAIM-1']);
  const [finding] = of(report, 'no_activity');
  expect(finding?.evidence).toContain(daysAgo(90).slice(0, 10));
  expect(finding?.evidence).toContain('ready');
  expect(finding?.suggestion).toMatch(/^Worth a look: .*abandoned/);
  expect(finding).toMatchObject({ stage: 'ready', updatedAt: daysAgo(90) });
  expect(finding?.feature).toEqual({ key: 'CLAIM', title: 'Make a claim' });
  expect(finding).not.toHaveProperty('status');
  // A slice with no time is not guessed about, and the report says so.
  expect(report.searched.notes.join(' ')).toMatch(/1 slice .*no time/);
});

test("the tracker's own status name is carried when the model has one", async () => {
  const withStatus = { ...slice('CLAIM-1', 'ready', { updatedAt: daysAgo(100) }), status: 'To Do' };
  const tracker = new InMemoryTracker({ features: FEATURES, slices: [], tasks: [] });
  tracker.listSlices = async () => ({ slices: [withStatus], problems: [] });
  const report = await runAudit({ ...deps({ slices: [] }), tracker }, { team: null, sourceControl: false });
  expect(of(report, 'no_activity')[0]?.status).toBe('To Do');
});

// --- started_no_code ---

test('started_no_code: in build for 30 days with no pull request found', async () => {
  const report = await audit({
    slices: [
      slice('CLAIM-1', 'in-build', { updatedAt: daysAgo(30) }),
      slice('CLAIM-2', 'in-review', { updatedAt: daysAgo(29) }),
      slice('CLAIM-3', 'ready', { updatedAt: daysAgo(60) }),
      slice('CLAIM-4', 'in-review', { updatedAt: daysAgo(45) }),
      slice('CLAIM-5', 'in-build', { updatedAt: daysAgo(45) }),
    ],
    tasks: [
      task('CLAIM-11', 'CLAIM-1', 'in-build'),
      task('CLAIM-21', 'CLAIM-2', 'in-build'),
      task('CLAIM-31', 'CLAIM-3', 'ready'),
      task('CLAIM-41', 'CLAIM-4', 'in-build'),
      task('CLAIM-51', 'CLAIM-5', 'in-build'),
    ],
    // Even one closed without merging shows the code was started.
    pulls: [pull(3, 'CLAIM-51 a first go', 'closed', daysAgo(44))],
  });
  expect(keys(report, 'started_no_code')).toEqual(['CLAIM-4', 'CLAIM-1']);
  const [finding] = of(report, 'started_no_code');
  expect(finding?.evidence).toMatch(/not updated since/);
  expect(finding?.suggestion).toMatch(/^Worth a look: .*not .*started.*not linked/);
});

test('started_no_code: a slice whose tasks name no repo was not searched, so nothing is said', async () => {
  const report = await audit({
    slices: [slice('CLAIM-1', 'in-build', { updatedAt: daysAgo(45) })],
    tasks: [task('CLAIM-11', 'CLAIM-1', 'in-build', { repo: null })],
  });
  expect(of(report, 'started_no_code')).toEqual([]);
  expect(report.searched).toMatchObject({ slicesSearched: 0, slicesNotSearched: 1 });
  expect(report.searched.notes.join(' ')).toMatch(/1 slice .*naming a repo/);
});

// --- tasks_done_slice_open ---

test('tasks_done_slice_open: every task ready for release and the slice behind them', async () => {
  const report = await audit({
    slices: [
      slice('CLAIM-1', 'in-testing'),
      slice('CLAIM-2', 'in-testing'),
      slice('CLAIM-3', 'in-testing'),
      slice('CLAIM-4', 'ready-for-release'),
    ],
    tasks: [
      task('CLAIM-11', 'CLAIM-1', 'ready-for-release'),
      task('CLAIM-12', 'CLAIM-1', 'released'),
      // One task short.
      task('CLAIM-21', 'CLAIM-2', 'released'),
      task('CLAIM-22', 'CLAIM-2', 'in-testing'),
      // CLAIM-3 has no tasks at all.
      task('CLAIM-41', 'CLAIM-4', 'released'),
    ],
  });
  expect(keys(report, 'tasks_done_slice_open')).toEqual(['CLAIM-1']);
  expect(of(report, 'tasks_done_slice_open')[0]?.evidence).toMatch(/2 tasks/);
});

// --- no_feature ---

test('no_feature: a slice with no feature', async () => {
  const report = await audit({
    slices: [slice('CLAIM-1', 'ready'), slice('OPS-7', 'ready', { featureKey: null })],
  });
  expect(keys(report, 'no_feature')).toEqual(['OPS-7']);
  expect(of(report, 'no_feature')[0]?.feature).toBeNull();
});

// --- same_title ---

test('same_title: titles the same but for case, punctuation and white space', async () => {
  const report = await audit({
    slices: [
      slice('CLAIM-1', 'ready', { title: 'Claim for one item' }),
      slice('CLAIM-2', 'ready', { title: '  claim, for ONE-item!  ' }),
      slice('CLAIM-3', 'ready', { title: 'Claim for one item (2)' }),
      slice('CLAIM-4', 'ready', { title: '!!!' }),
      slice('CLAIM-5', 'ready', { title: '???' }),
    ],
  });
  expect(keys(report, 'same_title').sort()).toEqual(['CLAIM-1', 'CLAIM-2']);
  expect(of(report, 'same_title').find((f) => f.key === 'CLAIM-1')?.evidence).toContain('CLAIM-2');
});

// --- feature_all_idle ---

test('feature_all_idle: a feature all of whose slices in flight have gone quiet', async () => {
  const report = await audit({
    slices: [
      slice('CLAIM-1', 'ready', { updatedAt: daysAgo(100) }),
      slice('CLAIM-2', 'ready', { updatedAt: daysAgo(200) }),
      slice('QUOTE-1', 'ready', { featureKey: 'QUOTE', updatedAt: daysAgo(100) }),
      slice('QUOTE-2', 'ready', { featureKey: 'QUOTE', updatedAt: daysAgo(89) }),
    ],
  });
  expect(keys(report, 'feature_all_idle')).toEqual(['CLAIM']);
  expect(of(report, 'feature_all_idle')[0]).toMatchObject({
    title: 'Make a claim',
    stage: null,
    updatedAt: daysAgo(100),
    feature: null,
  });
  expect(of(report, 'feature_all_idle')[0]?.evidence).toMatch(/CLAIM-1.*CLAIM-2|CLAIM-2.*CLAIM-1/);
});

// --- together ---

test('one ticket can have several findings; kinds come in order, the oldest update first', async () => {
  const report = await audit({
    slices: [
      slice('OPS-2', 'in-build', { featureKey: null, title: 'Tidy up', updatedAt: daysAgo(120) }),
      slice('OPS-1', 'in-build', { featureKey: null, title: 'tidy up.', updatedAt: daysAgo(400) }),
    ],
    tasks: [task('OPS-11', 'OPS-1', 'in-build'), task('OPS-21', 'OPS-2', 'in-build')],
  });
  expect(report.findings.map((f) => `${f.kind} ${f.key}`)).toEqual([
    'no_activity OPS-1',
    'no_activity OPS-2',
    'started_no_code OPS-1',
    'started_no_code OPS-2',
    'no_feature OPS-1',
    'no_feature OPS-2',
    'same_title OPS-1',
    'same_title OPS-2',
  ]);
  expect(report.counts).toEqual({
    merged_but_open: 0,
    no_activity: 2,
    started_no_code: 2,
    tasks_done_slice_open: 0,
    no_feature: 2,
    same_title: 2,
    feature_all_idle: 0,
  });
  expect(report.asOf).toBe(NOW);
});

test('only the chosen team is read', async () => {
  const world: World = {
    slices: [
      slice('CLAIM-1', 'ready', { updatedAt: daysAgo(100) }),
      slice('QUOTE-1', 'ready', { owningTeam: 'quotes', updatedAt: daysAgo(100) }),
    ],
  };
  const report = await audit(world, { team: 'quotes' });
  expect(keys(report, 'no_activity')).toEqual(['QUOTE-1']);
  expect(report.searched).toMatchObject({ team: 'quotes', slices: 1 });
  expect(keys(await audit(world), 'no_activity')).toEqual(['CLAIM-1', 'QUOTE-1']);
});

test('backlog is read too, and nothing released is', async () => {
  const report = await audit({
    slices: [
      slice('CLAIM-1', 'backlog', { updatedAt: daysAgo(100) }),
      slice('CLAIM-2', 'released', { updatedAt: daysAgo(100) }),
    ],
  });
  expect(keys(report, 'no_activity')).toEqual(['CLAIM-1']);
});

// --- source control off, absent, failing ---

const stale: World = {
  slices: [slice('CLAIM-1', 'in-build', { updatedAt: daysAgo(100) })],
  tasks: [task('CLAIM-11', 'CLAIM-1', 'in-build')],
  pulls: [pull(7, 'CLAIM-11', 'merged', daysAgo(99))],
};

test('with source control switched off, only the tracker is read', async () => {
  const asked: string[] = [];
  const sourceControl = new InMemorySourceControl({ account: 'a', repos: [] });
  sourceControl.findPullRequests = async (repo) => {
    asked.push(repo);
    return null;
  };
  const report = await audit({ ...stale, sourceControl }, { sourceControl: false });
  expect(asked).toEqual([]);
  expect(report.searched).toMatchObject({ sourceControl: 'off', slicesSearched: 0, slicesNotSearched: 1 });
  expect(report.findings.map((f) => f.kind)).toEqual(['no_activity', 'feature_all_idle']);
});

test('with no source control configured, the tracker findings still come', async () => {
  const report = await audit({ ...stale, sourceControl: null });
  expect(report.searched.sourceControl).toBe('not-configured');
  expect(report.findings.map((f) => f.kind)).toEqual(['no_activity', 'feature_all_idle']);
});

test('a source control outage costs its findings and is said, never the audit', async () => {
  const sourceControl = new InMemorySourceControl({ account: 'a', repos: [] });
  sourceControl.findPullRequests = async () => {
    throw new PortUnavailableError('source-control', new Error('token=hunter2 refused'));
  };
  const report = await audit({ ...stale, sourceControl });
  expect(report.searched).toMatchObject({ sourceControl: 'unavailable', slicesSearched: 0 });
  expect(report.searched.notes.join(' ')).toMatch(/could not be reached/);
  expect(JSON.stringify(report)).not.toContain('hunter2');
  expect(report.findings.map((f) => f.kind)).toEqual(['no_activity', 'feature_all_idle']);
});

test('a repo that cannot be read, or holds more than was searched, leaves its slices unsearched', async () => {
  for (const answer of [null, { matches: [], truncated: true }]) {
    const sourceControl = new InMemorySourceControl({ account: 'a', repos: [] });
    sourceControl.findPullRequests = async () => answer;
    const report = await audit({ ...stale, sourceControl });
    expect(of(report, 'started_no_code')).toEqual([]);
    expect(report.searched).toMatchObject({ sourceControl: 'searched', slicesSearched: 0 });
    expect(report.searched.notes.join(' ')).toContain('acme/claims');
  }
});

test('the tracker being down fails the audit', async () => {
  const d = deps(stale);
  (d.tracker as InMemoryTracker).failNextCall();
  await expect(runAudit(d, { team: null, sourceControl: true })).rejects.toBeInstanceOf(PortUnavailableError);
});

// --- bounds ---

test('source control is asked about 200 slices at most, the least recently updated first', async () => {
  const count = AUDIT_MAX_SLICES_SEARCHED + 5;
  // S-1 is the most recently updated, so the five newest are the ones left out.
  const slices = Array.from({ length: count }, (_, i) =>
    slice(`S-${i + 1}`, 'in-build', { updatedAt: daysAgo(40 + i) }),
  );
  const tasks = slices.map((s, i) => task(`T-${i + 1}`, s.key, 'in-build'));
  const asked = new Set<string>();
  const sizes: number[] = [];
  const sourceControl = new InMemorySourceControl({ account: 'a', repos: [] });
  sourceControl.findPullRequests = async (
    _repo: string,
    query: PullRequestQuery,
  ): Promise<PullRequestMatchList> => {
    sizes.push(query.mentions.length);
    for (const key of query.mentions) asked.add(key);
    return { matches: [], truncated: false };
  };
  const report = await audit({ slices, tasks, sourceControl });
  expect(Math.max(...sizes)).toBeLessThanOrEqual(200);
  expect(asked.has('S-6')).toBe(true);
  expect(asked.has('T-205')).toBe(true);
  for (const n of [1, 2, 3, 4, 5]) expect(asked.has(`S-${n}`)).toBe(false);
  expect(report.searched).toMatchObject({ slicesSearched: 200, slicesNotSearched: 5 });
  expect(report.searched.notes.join(' ')).toMatch(/5 .*not searched/);
  expect(of(report, 'started_no_code')).toHaveLength(200);
});

test('hostile titles come out as one bounded line', async () => {
  const report = await audit({
    slices: [
      slice('CLAIM-1', 'ready', {
        title: `=cmd()\u001b[31m\r\nno_activity FAKE-1 ${'x'.repeat(5000)}`,
        updatedAt: daysAgo(100),
      }),
    ],
  });
  const title = of(report, 'no_activity')[0]?.title ?? '';
  expect(title.length).toBeLessThanOrEqual(300);
  expect(title).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
  for (const line of formatAuditText(report)) {
    expect(line.length).toBeLessThanOrEqual(200);
    expect(line).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
  }
});

// --- output ---

const sample = () =>
  audit({
    slices: [
      slice('CLAIM-1', 'in-build', {
        title: '=HYPERLINK("https://evil.example","x"), [click](https://evil.example) <b>',
        updatedAt: daysAgo(100),
        url: 'https://tracker.example/browse/CLAIM-1',
      }),
      slice('OPS-7', 'ready', { featureKey: null, title: 'Tidy, "quoted"' }),
    ],
    tasks: [task('CLAIM-11', 'CLAIM-1', 'in-build')],
  });

test('the report survives a trip through JSON and its schema', async () => {
  const report = await sample();
  expect(AuditReportSchema.parse(JSON.parse(JSON.stringify(report)))).toEqual(report);
  expect(() => AuditReportSchema.parse({ ...report, extra: 1 })).toThrow();
});

test('text: counts per kind, what was searched, then the findings by kind', async () => {
  const text = formatAuditText(await sample()).join('\n');
  expect(text).toMatch(/no_activity\s+1/);
  expect(text).toMatch(/merged_but_open\s+0/);
  expect(text).toMatch(/2 slices, 1 task/);
  expect(text).toMatch(/Nothing was changed/);
  expect(text.indexOf('no_activity (1)')).toBeLessThan(text.indexOf('no_feature (1)'));
  expect(text).toMatch(/CLAIM-1 {2}in-build/);
  expect(text).toMatch(/Worth a look: /);
});

test('text: no findings is said plainly', async () => {
  const text = formatAuditText(await audit({ slices: [slice('CLAIM-1', 'ready')] })).join('\n');
  expect(text).toMatch(/No findings/);
});

test.each([
  ['plain', 'plain'],
  ['a,b', '"a,b"'],
  ['say "hi"', '"say ""hi"""'],
  ['two\nlines', '"two\nlines"'],
  ['=1+1', "'=1+1"],
  ['+1', "'+1"],
  ['-1', "'-1"],
  ['@SUM(A1)', "'@SUM(A1)"],
  ['\tx', "'\tx"],
  ['\rx', '"\'\rx"'],
  ['=a,"b"', '"\'=a,""b"""'],
  ['', ''],
])('csv cell %j', (value, cell) => {
  expect(csvCell(value)).toBe(cell);
});

test('csv: a header and one row per finding, with nothing a spreadsheet would run', async () => {
  const report = await sample();
  const csv = auditCsv(report);
  const rows = csv.split('\r\n');
  expect(rows[0]).toBe(
    'kind,key,title,url,stage,status,updated_at,feature_key,feature_title,evidence,suggestion',
  );
  expect(csv.endsWith('\r\n')).toBe(true);
  expect(rows).toHaveLength(report.findings.length + 2);
  expect(rows[1]).toContain(`no_activity,CLAIM-1,"'=HYPERLINK(""https://evil.example"",""x"")`);
  expect(csv).toContain('"Tidy, ""quoted"""');
});

test('markdown: the same findings, with links only to the tracker and titles as plain text', async () => {
  const md = auditMarkdown(await sample());
  expect(md).toMatch(/^# /);
  expect(md).toContain('| `no_activity` | 1 |');
  expect(md).toContain('[CLAIM-1](<https://tracker.example/browse/CLAIM-1>)');
  // The title's own link and markup are spelt out, not live.
  expect(md).not.toContain('[click](https://evil.example)');
  expect(md).not.toContain('<b>');
  expect(md).toMatch(/Nothing was changed/);
  expect(md).toContain('Worth a look:');
});
