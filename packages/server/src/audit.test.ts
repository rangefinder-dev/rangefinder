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
  type TrackerProblem,
} from '@rangefinder-dev/core';
import {
  PortUnavailableError,
  type PullRequestMatchList,
  type PullRequestQuery,
  type SliceQuery,
  type SourceControl,
} from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { type AuditOptions, plainLine, runAudit } from './audit.js';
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
  repo = REPO,
): SeedPullRequest => ({
  repo,
  number,
  title,
  body: '',
  author: 'ada',
  state,
  draft: false,
  baseRef: 'main',
  headRef: `branch-${number}`,
  headSha: 'a'.repeat(40),
  url: `https://example.com/${repo}/pull/${number}`,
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
  /** What the tracker says it hid or cut, as the Jira adapter would. */
  sliceProblems?: TrackerProblem[];
  taskProblems?: TrackerProblem[];
}

/** Every question the tracker was asked for its list of slices, newest last. */
const sliceQueries: SliceQuery[] = [];

function deps(world: World): Pick<Deps, 'tracker' | 'sourceControl' | 'clock' | 'config'> {
  const seed: TrackerSeed = { features: FEATURES, slices: world.slices, tasks: world.tasks ?? [] };
  const config = loadConfig(DEMO);
  const tracker = new InMemoryTracker(seed);
  const listSlices = tracker.listSlices.bind(tracker);
  const listTasksFor = tracker.listTasksFor.bind(tracker);
  tracker.listSlices = async (query) => {
    sliceQueries.push(query);
    const list = await listSlices(query);
    return { ...list, problems: [...list.problems, ...(world.sliceProblems ?? [])] };
  };
  tracker.listTasksFor = async (sliceKeys) => {
    const list = await listTasksFor(sliceKeys);
    return { ...list, problems: [...list.problems, ...(world.taskProblems ?? [])] };
  };
  return {
    tracker,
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

const audit = (
  world: World,
  options: { team?: string | null; sourceControl?: boolean } & Partial<AuditOptions> = {},
) =>
  runAudit(deps(world), {
    ...options,
    team: options.team ?? null,
    sourceControl: options.sourceControl ?? true,
  });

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
  // The slice's finding covers its task: the task is not pointed out a second time.
  expect(keys(report, 'merged_but_open')).toEqual(['CLAIM-1']);
  const [onSlice] = of(report, 'merged_but_open');
  expect(onSlice?.evidence).toContain('acme/claims #7');
  expect(onSlice?.evidence).toContain('acme/claims #8');
  expect(onSlice?.evidence).toContain(`${daysAgo(14).slice(0, 10)} UTC`);
  expect(onSlice?.evidence).toMatch(/that mention its key or its task's key/);
  expect(onSlice?.evidence).toMatch(/in acme\/claims/);
  expect(onSlice?.suggestion).toMatch(/^Worth a look: .*finished/);
  expect(report.counts.merged_but_open).toBe(1);
});

test('merged_but_open: some tasks with merged pull requests and others with none is not "all merged"', async () => {
  const report = await audit({
    slices: [slice('CLAIM-1', 'in-build')],
    tasks: [
      task('CLAIM-11', 'CLAIM-1', 'in-review'),
      task('CLAIM-12', 'CLAIM-1', 'in-build'),
      task('CLAIM-13', 'CLAIM-1', 'released'),
    ],
    pulls: [pull(8, 'CLAIM-11 the api', 'merged', daysAgo(20))],
  });
  // The task whose own pull request is merged is still worth a look; the slice is not.
  expect(keys(report, 'merged_but_open')).toEqual(['CLAIM-11']);
  const [onTask] = of(report, 'merged_but_open');
  expect(onTask?.evidence).toContain('CLAIM-1');
  expect(onTask?.evidence).toMatch(/that mentions its key/);
  expect(onTask?.evidence).toContain('acme/claims #8');
  expect(onTask?.updatedAt).toBeNull();
});

test('merged_but_open: pull requests that name only the slice say how many tasks have none', async () => {
  const report = await audit({
    slices: [slice('CLAIM-1', 'in-build')],
    tasks: [task('CLAIM-11', 'CLAIM-1', 'in-build'), task('CLAIM-12', 'CLAIM-1', 'in-build')],
    pulls: [pull(7, 'CLAIM-1 the form', 'merged', daysAgo(20))],
  });
  expect(keys(report, 'merged_but_open')).toEqual(['CLAIM-1']);
  expect(of(report, 'merged_but_open')[0]?.evidence).toMatch(/2 of 2 tasks have no pull request found/);
});

test('merged_but_open: a pull request with no known time is not dated 1970, and nothing is said', async () => {
  for (const when of ['1970-01-01T00:00:00.000Z', '']) {
    const sourceControl = new InMemorySourceControl({ account: 'a', repos: [] });
    sourceControl.findPullRequests = async () => ({
      matches: [
        {
          pullRequest: { ...pull(7, 'CLAIM-1', 'merged', daysAgo(20)), updatedAt: when },
          mentions: ['CLAIM-1'],
        },
      ],
      truncated: false,
    });
    const report = await audit({
      slices: [slice('CLAIM-1', 'in-build', { updatedAt: daysAgo(100) })],
      tasks: [task('CLAIM-11', 'CLAIM-1', 'in-build')],
      sourceControl,
    });
    expect(of(report, 'merged_but_open')).toEqual([]);
    expect(JSON.stringify(report)).not.toContain('1970');
    // It is still a pull request found: the slice is not said to have no code.
    expect(of(report, 'started_no_code')).toEqual([]);
    expect(of(report, 'no_activity')[0]?.evidence).toMatch(/1 merged/);
  }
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

test('merged_but_open: one merged and one closed without merging is not "every one merged"', async () => {
  const report = await audit({
    slices: [slice('CLAIM-1', 'in-build', { updatedAt: daysAgo(100) })],
    tasks: [task('CLAIM-11', 'CLAIM-1', 'in-build')],
    pulls: [
      pull(7, 'CLAIM-1 the form', 'merged', daysAgo(40)),
      pull(8, 'CLAIM-1 abandoned', 'closed', daysAgo(2)),
    ],
  });
  expect(of(report, 'merged_but_open')).toEqual([]);
  // The other findings on the ticket say what was found, the unmerged one by name.
  const evidence = of(report, 'no_activity')[0]?.evidence ?? '';
  expect(evidence).toMatch(/1 merged/);
  expect(evidence).toMatch(/1 closed without merging \(acme\/claims #8\)/);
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
  expect(finding?.evidence).toContain(`${daysAgo(90).slice(0, 10)} UTC`);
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
  expect(finding?.evidence).toMatch(/not updated since \d{4}-\d\d-\d\d UTC/);
  expect(finding?.evidence).toMatch(
    /no pull request that mentions its key or its task's key was found in acme\/claims/,
  );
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
      slice('CLAIM-2', 'ready', { title: '  "claim  for\tONE item!"  ' }),
      slice('CLAIM-3', 'ready', { title: 'Claim for one item (2)' }),
      slice('CLAIM-4', 'ready', { title: '!!!' }),
      slice('CLAIM-5', 'ready', { title: '???' }),
    ],
  });
  expect(keys(report, 'same_title').sort()).toEqual(['CLAIM-1', 'CLAIM-2']);
  const evidence = of(report, 'same_title').find((f) => f.key === 'CLAIM-1')?.evidence ?? '';
  expect(evidence).toContain('CLAIM-2');
  expect(evidence).toMatch(/1 other slice read has the same title/);
});

test('same_title: what is inside a title is never ignored, be it a symbol, a mark or a full stop', async () => {
  const titles = [
    'C++ upgrade',
    'C# upgrade',
    'C upgrade',
    'v1.2',
    'v12',
    'resume',
    'résumé',
    're\u0301sume\u0301',
    'one-item',
    'one item',
  ];
  const report = await audit({
    slices: titles.map((title, i) => slice(`CLAIM-${i + 1}`, 'ready', { title })),
  });
  // Only the two spellings of the same accented word are the same title.
  expect(keys(report, 'same_title').sort()).toEqual(['CLAIM-7', 'CLAIM-8']);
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
  const evidence = of(report, 'feature_all_idle')[0]?.evidence ?? '';
  expect(evidence).toMatch(/CLAIM-1.*CLAIM-2|CLAIM-2.*CLAIM-1/);
  expect(evidence).toMatch(/^All 2 of its slices read have not been updated/);
  expect(evidence).not.toMatch(/in flight/);
  expect(evidence).toContain(`${daysAgo(100).slice(0, 10)} UTC`);
});

test('feature_all_idle: with a team chosen, the evidence says whose slices were read', async () => {
  const report = await audit(
    {
      slices: [
        slice('CLAIM-1', 'ready', { updatedAt: daysAgo(100) }),
        slice('CLAIM-2', 'ready', { owningTeam: 'quotes', updatedAt: daysAgo(1) }),
      ],
    },
    { team: 'claims' },
  );
  expect(of(report, 'feature_all_idle')[0]?.evidence).toMatch(
    /^The only one of its slices read for team claims has not been updated/,
  );
});

// --- what the tracker hid or cut ---

const CUT: TrackerProblem = {
  code: 'too_many_slices',
  message: 'Only the 2 least recently updated slices are shown: Jira has more in flight.',
};
const idlePair: World = {
  slices: [
    slice('CLAIM-1', 'ready', { title: 'Same', updatedAt: daysAgo(100) }),
    slice('CLAIM-2', 'ready', { title: 'same', updatedAt: daysAgo(200) }),
  ],
};

test('the tracker is asked to keep the least recently updated, should it have to cut', async () => {
  sliceQueries.length = 0;
  await audit(idlePair, { team: 'claims' });
  expect(sliceQueries[0]).toEqual({ owningTeam: 'claims', keep: 'oldest' });
});

test('a list of slices cut short is the first thing the report says, in every form', async () => {
  const report = await audit({ ...idlePair, sliceProblems: [CUT] });
  expect(report.warning).toMatch(/^Not every slice in flight was read/);
  expect(report.warning).toContain('Only the 2 least recently updated slices are shown');
  expect(report.warning).toContain('tracker.maxSlices');
  expect(report.warning).toContain('tracker.scope');
  expect(formatAuditText(report)[0]).toMatch(/^WARNING: Not every slice in flight was read/);
  expect(auditMarkdown(report).split('\n')[0]).toMatch(
    /^\*\*Warning:\*\* Not every slice in flight was read/,
  );
  expect(AuditReportSchema.parse(JSON.parse(JSON.stringify(report))).warning).toBe(report.warning);
  // Nothing is said about "all" of anything: a feature's other slices may be among those not read.
  expect(of(report, 'feature_all_idle')).toEqual([]);
  expect(of(report, 'same_title')[0]?.evidence).toMatch(/other slice read has/);
  expect(report.searched.notes.join(' ')).toMatch(/feature_all_idle .*held back/);
  expect(keys(report, 'no_activity')).toEqual(['CLAIM-2', 'CLAIM-1']);
});

test('with nothing cut there is no warning, and the report starts as it always did', async () => {
  const report = await audit(idlePair);
  expect(report.warning).toBeNull();
  expect(formatAuditText(report)[0]).toMatch(/^Audit as of/);
  expect(auditMarkdown(report)).toMatch(/^# /);
  expect(keys(report, 'feature_all_idle')).toEqual(['CLAIM']);
});

test('slices hidden in an unmapped status also hold feature_all_idle back', async () => {
  const report = await audit({
    ...idlePair,
    sliceProblems: [
      {
        code: 'unmapped_status',
        message: '1 slice is hidden: "In UAT".',
        status: 'In UAT',
        count: 1,
        of: 'slice',
      },
    ],
  });
  expect(of(report, 'feature_all_idle')).toEqual([]);
  expect(report.warning).toBeNull();
  expect(report.searched.notes.join(' ')).toMatch(/feature_all_idle .*held back/);
});

const hiding = (over: Partial<TrackerProblem> = {}): TrackerProblem => ({
  code: 'unmapped_status',
  message: '1 task is hidden: the Jira status "Blocked" is not mapped to a stage.',
  status: 'Blocked',
  count: 1,
  of: 'task',
  ...over,
});
/** Three slices, each of which would get one of the findings that rest on knowing every task. */
const restingOnTasks: World = {
  slices: [
    slice('CLAIM-1', 'in-testing', { updatedAt: daysAgo(100) }),
    slice('CLAIM-2', 'in-build', { updatedAt: daysAgo(100) }),
    slice('CLAIM-3', 'in-build', { updatedAt: daysAgo(100) }),
  ],
  tasks: [
    task('CLAIM-11', 'CLAIM-1', 'released', { repo: null }),
    task('CLAIM-21', 'CLAIM-2', 'in-build'),
    task('CLAIM-31', 'CLAIM-3', 'in-build'),
  ],
  pulls: [pull(7, 'CLAIM-21', 'merged', daysAgo(50))],
};
const resting = (report: AuditReport) =>
  report.findings
    .filter((f) => ['merged_but_open', 'started_no_code', 'tasks_done_slice_open'].includes(f.kind))
    .map((f) => `${f.kind} ${f.key}`);

test('with every task seen, the findings that rest on the tasks are made', async () => {
  expect(resting(await audit(restingOnTasks))).toEqual([
    'merged_but_open CLAIM-2',
    'started_no_code CLAIM-3',
    'tasks_done_slice_open CLAIM-1',
  ]);
});

test('tasks hidden in an unmapped status: nothing that rests on "every task" is said of any slice', async () => {
  const asked: string[] = [];
  const sourceControl = new InMemorySourceControl({ account: 'a', repos: [] });
  sourceControl.findPullRequests = async (_repo, query) => {
    asked.push(...query.mentions);
    return { matches: [], truncated: false };
  };
  const report = await audit({ ...restingOnTasks, taskProblems: [hiding()], sourceControl });
  expect(resting(report)).toEqual([]);
  expect(keys(report, 'no_activity')).toHaveLength(3);
  const notes = report.searched.notes.join(' ');
  expect(notes).toMatch(
    /merged_but_open, started_no_code and tasks_done_slice_open were held back for every slice/,
  );
  expect(notes).toContain('"Blocked"');
  expect(notes).toMatch(/tracker\.statusMap/);
  // No search is spent on a slice nothing can be said of.
  expect(asked).toEqual([]);
});

test('hidden tasks whose slices the tracker names hold back those slices only', async () => {
  const report = await audit({ ...restingOnTasks, taskProblems: [hiding({ sliceKeys: ['CLAIM-2'] })] });
  expect(resting(report)).toEqual(['started_no_code CLAIM-3', 'tasks_done_slice_open CLAIM-1']);
  expect(report.searched.notes.join(' ')).toMatch(/held back for 1 slice \(CLAIM-2\)/);
});

test('a list of tasks cut short holds every slice back', async () => {
  const report = await audit({
    ...restingOnTasks,
    taskProblems: [{ code: 'too_many_tasks', message: 'Only the first 5000 tasks are counted.' }],
  });
  expect(resting(report)).toEqual([]);
  expect(report.searched.notes.join(' ')).toMatch(/held back for every slice/);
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

test('a team with no slices is told which teams there are, so a typo is not a clean bill', async () => {
  const world: World = {
    slices: [
      slice('CLAIM-1', 'ready'),
      slice('QUOTE-1', 'ready', { owningTeam: 'quotes' }),
      slice('X-1', 'ready', { owningTeam: 'ev\u202eil\u001b[31m' }),
    ],
  };
  const report = await audit(world, { team: 'cliams' });
  expect(report.findings).toEqual([]);
  const note = report.searched.notes.find((n) => n.includes('cliams')) ?? '';
  expect(note).toMatch(/No slice in flight belongs to team "cliams"/);
  expect(note).toMatch(/claims, .*quotes/);
  expect(note).not.toMatch(/[\u001b\u202e]/);
  expect(formatAuditText(report).join('\n')).toContain('No slice in flight belongs to team "cliams"');
  // A team that has slices gets no such note.
  expect((await audit(world, { team: 'quotes' })).searched.notes.join(' ')).not.toMatch(/No slice in flight/);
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
  const failures: string[] = [];
  const report = await audit(
    { ...stale, sourceControl },
    { onSourceControlFailure: (repo, cause) => failures.push(`${repo}: ${cause}`) },
  );
  expect(report.searched).toMatchObject({ sourceControl: 'unavailable', slicesSearched: 0 });
  expect(report.searched.notes.join(' ')).toMatch(/could not be reached/);
  // The cause is for whoever ran it, never for the report, which is made to be passed around.
  expect(JSON.stringify(report)).not.toContain('refused');
  expect(failures).toEqual(['acme/claims: token=hunter2 refused']);
  expect(report.findings.map((f) => f.kind)).toEqual(['no_activity', 'feature_all_idle']);
});

test('one repo failing costs only the slices with tasks there', async () => {
  const world: World = {
    slices: [
      slice('CLAIM-1', 'in-build', { updatedAt: daysAgo(100) }),
      slice('CLAIM-2', 'in-build', { updatedAt: daysAgo(100) }),
    ],
    tasks: [
      task('CLAIM-11', 'CLAIM-1', 'in-build', { repo: 'acme/down' }),
      task('CLAIM-21', 'CLAIM-2', 'in-build'),
    ],
  };
  const failures: string[] = [];
  const sourceControl = new InMemorySourceControl({ account: 'a', repos: [] });
  sourceControl.findPullRequests = async (repo) => {
    if (repo === 'acme/down') {
      throw new PortUnavailableError('source-control', new Error(`timed out\n\u001b[31m${'x'.repeat(900)}`));
    }
    return { matches: [], truncated: false };
  };
  const report = await audit(
    { ...world, sourceControl },
    { onSourceControlFailure: (repo, cause) => failures.push(`${repo}: ${cause}`) },
  );
  expect(keys(report, 'started_no_code')).toEqual(['CLAIM-2']);
  expect(report.searched).toMatchObject({
    sourceControl: 'searched',
    slicesSearched: 1,
    repos: ['acme/claims'],
    reposNotSearched: ['acme/down'],
  });
  expect(report.searched.notes.join(' ')).toMatch(/acme\/down: could not be reached/);
  expect(JSON.stringify(report)).not.toContain('timed out');
  expect(failures).toHaveLength(1);
  expect(failures[0]).toMatch(/^acme\/down: timed out /);
  expect(failures[0]?.length).toBeLessThanOrEqual(220);
  expect(failures[0]).not.toMatch(/[\u0000-\u001f]/);
  // Text: only the repo that answered is counted as looked in; the other is named apart.
  const text = formatAuditText(report).join('\n');
  expect(text).toMatch(/looked for in 1 repo \(acme\/claims\)/);
  expect(text).toMatch(/Not searched in full: acme\/down/);
});

test('a repo found to hold more than was searched is not asked again', async () => {
  // 150 slices with a task each: 300 keys, which is two searches of the one repo.
  const slices = Array.from({ length: 150 }, (_, i) =>
    slice(`S-${i + 1}`, 'in-build', { updatedAt: daysAgo(40) }),
  );
  const tasks = slices.map((s, i) => task(`T-${i + 1}`, s.key, 'in-build'));
  for (const truncated of [false, true]) {
    let calls = 0;
    const sourceControl = new InMemorySourceControl({ account: 'a', repos: [] });
    sourceControl.findPullRequests = async () => {
      calls += 1;
      return { matches: [], truncated };
    };
    const report = await audit({ slices, tasks, sourceControl });
    expect(calls).toBe(truncated ? 1 : 2);
    if (truncated) {
      expect(report.searched.notes.join(' ')).toContain('sourceControl.maxPullRequestsScanned');
      expect(report.searched.slicesSearched).toBe(0);
    }
  }
});

test('no search is spent on a slice that could get no finding about pull requests', async () => {
  const asked: string[] = [];
  const sourceControl = new InMemorySourceControl({ account: 'a', repos: [] });
  sourceControl.findPullRequests = async (_repo, query) => {
    asked.push(...query.mentions);
    return { matches: [], truncated: false };
  };
  const report = await audit({
    slices: [slice('CLAIM-1', 'ready-for-release'), slice('CLAIM-2', 'in-build')],
    tasks: [task('CLAIM-11', 'CLAIM-1', 'released'), task('CLAIM-21', 'CLAIM-2', 'in-build')],
    sourceControl,
  });
  expect(asked.sort()).toEqual(['CLAIM-2', 'CLAIM-21']);
  expect(report.searched).toMatchObject({ slicesSearched: 1, slicesNotSearched: 1 });
  expect(report.searched.notes.join(' ')).toMatch(/1 slice was not searched .*ready-for-release or beyond/);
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

const countingSourceControl = (answer: (repo: string) => Promise<PullRequestMatchList | null>) => {
  const calls: string[] = [];
  const sourceControl = new InMemorySourceControl({ account: 'a', repos: [] });
  sourceControl.findPullRequests = async (repo) => {
    calls.push(repo);
    return answer(repo);
  };
  return { calls, sourceControl };
};
const nothing = async () => ({ matches: [], truncated: false });

test('at most 20 repos are searched, and the rest are named as not searched', async () => {
  const names = Array.from({ length: 25 }, (_, i) => `acme/r${String(i + 1).padStart(2, '0')}`);
  const slices = names.map((_, i) => slice(`S-${i + 1}`, 'in-build', { updatedAt: daysAgo(40) }));
  const tasks = names.map((repo, i) => task(`T-${i + 1}`, `S-${i + 1}`, 'in-build', { repo }));
  const { calls, sourceControl } = countingSourceControl(nothing);
  const report = await audit({ slices, tasks, sourceControl });
  expect([...calls].sort()).toEqual(names.slice(0, 20));
  expect(report.searched.repos).toEqual(names.slice(0, 20));
  expect(report.searched.reposNotSearched).toEqual(names.slice(20));
  expect(report.searched).toMatchObject({ slicesSearched: 20, slicesNotSearched: 5 });
  expect(report.searched.notes.join(' ')).toMatch(/Tasks name 25 repos; only the first 20/);
  expect(of(report, 'started_no_code')).toHaveLength(20);
});

test('at most 60 searches are made, and a repo that would take it past that is not asked', async () => {
  // 200 slices of 16 tasks, spread over 4 repos: 3400 keys, so 17 searches, for each repo.
  const names = ['acme/a', 'acme/b', 'acme/c', 'acme/d'];
  const slices = Array.from({ length: 200 }, (_, i) =>
    slice(`S-${i + 1}`, 'in-build', { updatedAt: daysAgo(40) }),
  );
  const tasks = slices.flatMap((s, i) =>
    Array.from({ length: 16 }, (_, t) =>
      task(`T-${i * 16 + t + 1}`, s.key, 'in-build', { repo: names[t % 4] as string }),
    ),
  );
  const { calls, sourceControl } = countingSourceControl(nothing);
  const report = await audit({ slices, tasks, sourceControl });
  expect(calls.length).toBe(51);
  expect(calls.length).toBeLessThanOrEqual(60);
  expect(new Set(calls)).toEqual(new Set(['acme/a', 'acme/b', 'acme/c']));
  expect(report.searched.reposNotSearched).toEqual(['acme/d']);
  expect(report.searched.notes.join(' ')).toMatch(/acme\/d was not searched: .*at most 60 searches/);
  // Every slice has a task in the repo that was not asked, so none is said to have no code.
  expect(report.searched.slicesSearched).toBe(0);
  expect(of(report, 'started_no_code')).toEqual([]);
});

test('once the time allowed for source control has run out, what is left is not asked', async () => {
  const names = Array.from({ length: 8 }, (_, i) => `acme/r${i + 1}`);
  const slices = names.map((_, i) => slice(`S-${i + 1}`, 'in-build', { updatedAt: daysAgo(40) }));
  const tasks = names.map((repo, i) => task(`T-${i + 1}`, `S-${i + 1}`, 'in-build', { repo }));
  const { calls, sourceControl } = countingSourceControl(async () => {
    await new Promise((done) => setTimeout(done, 30));
    return { matches: [], truncated: false };
  });
  const report = await audit({ slices, tasks, sourceControl }, { budgetMs: 10 });
  // The first three are asked together; by the time they answer, the time is up.
  expect(calls).toHaveLength(3);
  expect(report.searched.repos).toHaveLength(3);
  expect(report.searched.reposNotSearched).toHaveLength(5);
  expect(report.searched).toMatchObject({ sourceControl: 'searched', slicesSearched: 3 });
  expect(report.searched.notes.join(' ')).toMatch(/time allowed for source control ran out/);
  expect(of(report, 'started_no_code')).toHaveLength(3);
});

test('plain lines: nothing unseen survives, and it is removed before the line is cut', () => {
  expect(plainLine('a\u061cb\u{e0001}\u{e0041}\u{e007f}c\u3164d\u202ee', 50)).toBe('a b c d e');
  // A run of unseen characters longer than the line does not push the words out of it.
  expect(plainLine(`${'\u200b'.repeat(5000)}words`, 10)).toBe('words');
  expect(plainLine(`${'\u{e0020}'.repeat(5000)}words`, 10)).toBe('words');
  expect(Array.from(plainLine('x'.repeat(500), 10))).toHaveLength(10);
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
  // Where a spreadsheet splits on semicolons, what follows one could start a cell of its own.
  ['a;b', '"a;b"'],
  ['a;=cmd', '"\'a;=cmd"'],
  ['a;+1', '"\'a;+1"'],
  ['a;-1', '"\'a;-1"'],
  ['a;@x', '"\'a;@x"'],
  ['a; b', '"a; b"'],
  // The full-width forms are read as the plain ones.
  ['\uff1d1+1', "'\uff1d1+1"],
  ['\uff0b1', "'\uff0b1"],
  ['\uff0d1', "'\uff0d1"],
  ['\uff20SUM(A1)', "'\uff20SUM(A1)"],
  ['x;\uff1dcmd', '"\'x;\uff1dcmd"'],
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

test('markdown: an email address in a title does not become a link', async () => {
  const md = auditMarkdown(
    await audit({
      slices: [slice('CLAIM-1', 'ready', { title: 'Ask ada@example.com, cc @bob', updatedAt: daysAgo(100) })],
    }),
  );
  expect(md).not.toContain('ada@example.com');
  expect(md).toContain('ada`@`example.com');
  // An "@" that is not inside an address is left as it is.
  expect(md).toContain('cc @bob');
});

test('text: no line is longer than 200 characters, the warning and the notes included', async () => {
  const long = `Only the 2 least recently updated slices are shown. ${'more '.repeat(200)}`;
  const report = await audit({
    slices: [
      slice('CLAIM-1', 'in-build', { title: 'x'.repeat(900), updatedAt: daysAgo(100) }),
      slice('CLAIM-2', 'in-build', { title: 'y'.repeat(900), updatedAt: daysAgo(100) }),
    ],
    tasks: [task('CLAIM-11', 'CLAIM-1', 'in-build', { repo: `acme/${'r'.repeat(90)}` })],
    sliceProblems: [{ code: 'too_many_slices', message: long }],
    taskProblems: [hiding({ message: 'z'.repeat(900) })],
  });
  const lines = formatAuditText(report);
  for (const line of lines) expect(Array.from(line).length).toBeLessThanOrEqual(200);
  // The warning is whole, over as many lines as it takes, before anything else.
  const head = lines.slice(0, lines.indexOf('')).join(' ');
  expect(head).toMatch(/^WARNING: Not every slice in flight was read/);
  expect(head).toContain('tracker.maxSlices');
  expect(lines.some((line) => line.startsWith('Audit as of'))).toBe(true);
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
