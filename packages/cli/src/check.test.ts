import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  InMemorySourceControl,
  InMemoryTracker,
  sampleData,
  sampleSourceControl,
} from '@rangefinder-dev/adapter-memory';
import {
  ConfigError,
  loadConfig,
  type RangefinderConfig,
  RangefinderConfigSchema,
  UnconfiguredAgent,
} from '@rangefinder-dev/compose';
import { STAGES, stageWritten } from '@rangefinder-dev/core';
import {
  AgentFailure,
  type AgentFailureCode,
  type AgentFailureDetail,
  PortUnavailableError,
  type RankSource,
  type SourceControl,
  type Tracker,
} from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import {
  agentAllowanceMs,
  type CheckParts,
  type CheckReport,
  checkSetup,
  formatCheck,
  withoutSecrets,
} from './check.js';
import { type Io, run } from './main.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const SECRET_TOKEN = 'ghp_SECRETtokenVALUE123';
const SECRET_EMAIL = 'bot@insurer.example';
const SECRET_HOOK = 'https://hooks.example/services/T000/B000/secretpath';

const jira = {
  kind: 'jira',
  baseUrl: 'https://insurer.atlassian.net',
  projectKey: 'CLAIM',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap: { 'In Dev': 'in-build' },
};
const github = (repos: string[] = sampleSourceControl().repos.map((r) => r.repo)) => ({
  kind: 'github',
  tokenEnv: 'GH_TOKEN',
  repos,
});

function config(overrides: Record<string, unknown> = {}): RangefinderConfig {
  return RangefinderConfigSchema.parse({
    modules: { plan: true, review: true, boardSummary: true },
    tracker: jira,
    sourceControl: github(),
    identity: { kind: 'local', user: { id: 'u', name: 'Ada Lovelace', email: 'ada@insurer.example' } },
    ...overrides,
  });
}

function parts(given: RangefinderConfig, overrides: Partial<CheckParts> = {}): CheckParts {
  const tracker = new InMemoryTracker(sampleData());
  return {
    config: given,
    configPath: '/etc/rangefinder/config.yaml',
    tracker: () => ({ tracker, trackerWriter: null }),
    sourceControl: () => new InMemorySourceControl(sampleSourceControl()),
    agent: () => null,
    notifier: () => null,
    ...overrides,
  };
}

const section = (report: CheckReport, name: string) => {
  const found = report.sections.find((s) => s.name === name);
  if (!found) throw new Error(`no section ${name}`);
  return found;
};
const words = (report: CheckReport) => formatCheck(report).join('\n');
const down = (port: 'tracker' | 'source-control', cause: string) =>
  new PortUnavailableError(port, new Error(cause));

function io(env: Record<string, string | undefined> = { RANGEFINDER_CONFIG: DEMO }) {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = { out: (l) => out.push(l), err: (l) => err.push(l), env };
  return { out, err, value };
}

test('a working setup is ok in every configured section, in a fixed order', async () => {
  const report = await checkSetup(parts(config()));
  expect(report.sections.map((s) => s.name)).toEqual([
    'config',
    'tracker',
    'source-control',
    'agent',
    'notifier',
    'identity',
    'settings',
    'adoption',
  ]);
  expect(report.sections.map((s) => s.status)).toEqual([
    'ok',
    'ok',
    'ok',
    'not configured',
    'not configured',
    'ok',
    'not configured',
    'ok',
  ]);
  expect(report.ok).toBe(true);
});

test('config says which file was loaded and which modules are on', async () => {
  const text = words(
    await checkSetup(parts(config({ modules: { plan: true, review: true, boardSummary: false } }))),
  );
  expect(text).toContain('/etc/rangefinder/config.yaml');
  expect(text).toMatch(/Modules on: plan, review/);
  expect(text).toContain(
    'Note: modules.boardSummary is off, so the Upstream, Team board and Release tabs are hidden.',
  );
  expect(text).not.toMatch(/Features|Walk the board tab/);
});

test('config points out that the limit on Selected is the book\u2019s suggestion until board.selectedLimit is set', async () => {
  const unset = section(await checkSetup(parts(config())), 'config').lines;
  expect(unset).toContain(
    'Note: board.selectedLimit is not set, so the limit on features in Selected is the book\u2019s suggestion of 2, and the board says so. Over it the board says slicing runs ahead of delivery. It advises: nothing is refused.',
  );
  const set = section(await checkSetup(parts(config({ board: { selectedLimit: 1 } }))), 'config').lines;
  expect(set).toContain(
    'Selected: more than 1 feature in Selected is pointed out on the Upstream board as slicing running ahead of delivery (board.selectedLimit). It advises: nothing is refused.',
  );
  expect(set.join(' ')).not.toContain('board.selectedLimit is not set');
});

test('config says that limits on Claimed are on the team boards and the Upstream board counts none: per team, by the older board.upstreamLimit, or not set', async () => {
  const none = section(await checkSetup(parts(config())), 'config').lines;
  expect(none).toContain(
    'Note: no limit on Claimed is set. Limits are on the team boards, not on the Upstream board: set board.claimedLimit (1 or 2 for each team) for the slice limit of a team board.',
  );
  const fallback = section(await checkSetup(parts(config({ board: { upstreamLimit: 5 } }))), 'config').lines;
  expect(fallback).toContain(
    'Note: board.upstreamLimit (5) is set, but the Upstream board counts nothing against a limit on Claimed any more: the book puts the limit on each team\u2019s own board. It is still read, so the file loads. Set board.claimedLimit per team (1 or 2) for the limit that is used.',
  );
  const perTeam = section(
    await checkSetup(parts(config({ board: { claimedLimit: { claims: 2, sales: 1 }, upstreamLimit: 5 } }))),
    'config',
  ).lines;
  expect(perTeam).toContain(
    'Claimed: each team has its own limit (board.claimedLimit: claims 2, sales 1), kept for the team boards. The Upstream board counts each team\u2019s claimed slices and no total against any limit, since a finished slice waits in Claimed until it is deployed. Nothing is refused. board.upstreamLimit is not read while teams have limits, and counts nothing on the Upstream board.',
  );
});

test('config says the slice limit and the name form, what each does, and when it is switched off', async () => {
  const lines = section(await checkSetup(parts(config())), 'config').lines;
  expect(lines).toContain(
    'Slice limit: a team with more than 2 slices claimed and not yet proved is pointed out on the Team board and in Walk the board, and a claim that would make one more asks for a comment (not set: 2 is the book\u2019s suggestion, set board.sliceLimit to change it). Nothing is refused.',
  );
  expect(lines).toContain(
    'Name form: a slice named by number, such as "Claims, slice 3", is counted on the Upstream board and in Walk the board, because the book names a slice for what the user can do (board.sliceNameForm; its default, "{outcome}", holds a title to nothing else). A team that set a template of its own is held to that instead. It advises: nothing is renamed or refused.',
  );
  const off = section(
    await checkSetup(parts(config({ board: { sliceLimit: null, sliceNameForm: null } }))),
    'config',
  ).lines;
  expect(off).toContain(
    'Note: the slice limit is off (null), so slices are not counted against a limit, and the gate two-active-slices is not there.',
  );
  expect(off).toContain(
    'Note: board.sliceNameForm is null, so the names of slices are not held to a form and nothing is said of them.',
  );
  const own = section(
    await checkSetup(parts(config({ board: { sliceLimit: 1, sliceNameForm: '{feature} / {outcome}' } }))),
    'config',
  ).lines;
  expect(own).toContain(
    'Slice limit: a team with more than 1 slice claimed and not yet proved is pointed out on the Team board and in Walk the board, and a claim that would make one more asks for a comment (board.sliceLimit). Nothing is refused.',
  );
  expect(own).toContain(
    'Name form: slices whose title does not follow the template "{feature} / {outcome}" are counted on the Upstream board and in Walk the board (board.sliceNameForm). It advises: nothing is renamed or refused.',
  );
});

test('the retired board.activeSlicesLimit is still read, and check says it is retired', async () => {
  const lines = section(await checkSetup(parts(config({ board: { activeSlicesLimit: 1 } }))), 'config').lines;
  expect(lines).toContain(
    'Note: board.activeSlicesLimit is retired, and still read as the slice limit (1). Use board.sliceLimit instead; a team\u2019s own limit is board.claimedLimit.',
  );
  expect(lines.some((line) => line.startsWith('Slice limit: a team with more than 1 slice claimed'))).toBe(
    true,
  );
});

test('a team that set the old name form keeps it, and config says it is held to that template', async () => {
  const lines = section(
    await checkSetup(parts(config({ board: { sliceNameForm: '{feature}, slice {n}: {outcome}' } }))),
    'config',
  ).lines;
  expect(lines).toContain(
    'Name form: slices whose title does not follow the template "{feature}, slice {n}: {outcome}" are counted on the Upstream board and in Walk the board (board.sliceNameForm). It advises: nothing is renamed or refused.',
  );
});

test('config says the shaping limit, that it only advises, and when it is switched off', async () => {
  const SAID =
    'Shaping limit: a team with more than 1 slice in Shaping and Specifying together is pointed out on the Upstream board and in Walk the board (board.shapedLimit; 1 is the book\u2019s number). It advises: it is not a gate, and nothing is refused.';
  expect(section(await checkSetup(parts(config())), 'config').lines).toContain(SAID);
  const five = section(await checkSetup(parts(config({ board: { shapedLimit: 5 } }))), 'config').lines;
  expect(five).toContain(
    'Shaping limit: a team with more than 5 slices in Shaping and Specifying together is pointed out on the Upstream board and in Walk the board (board.shapedLimit). It advises: it is not a gate, and nothing is refused.',
  );
  const off = section(await checkSetup(parts(config({ board: { shapedLimit: null } }))), 'config').lines;
  expect(off).toContain(
    'Note: board.shapedLimit is null, so slices in Shaping and Specifying are not counted and nothing is said of them.',
  );
  // With the boards off there is nowhere it would be said.
  const hidden = section(
    await checkSetup(parts(config({ modules: { plan: false, review: false, boardSummary: false } }))),
    'config',
  ).lines;
  expect(hidden.join('\n')).not.toMatch(/shaping limit/i);
});

test('config points out a missing In review limit, and which limits are the suggested ones', async () => {
  const REVIEW =
    'Note: In review has no limit (board.limits.in-review). The book suggests the team sets one; there is no suggested number for it.';
  const unset = section(await checkSetup(parts(config())), 'config').lines;
  expect(unset).toContain(REVIEW);
  expect(unset).toContain(
    'Limits: Planning 2 and In testing 2 are the book\u2019s suggested limits, in use because board.limits sets none for those columns. The Team board says so beside each. Limits only advise: nothing is refused.',
  );
  // Lifted on purpose is still no limit, and still worth saying.
  const lifted = section(
    await checkSetup(parts(config({ board: { limits: { 'in-review': null } } }))),
    'config',
  ).lines;
  expect(lifted).toContain(REVIEW);
  const set = section(
    await checkSetup(
      parts(config({ board: { limits: { ready: 5, 'in-build': 3, 'in-review': 2, 'in-testing': 3 } } })),
    ),
    'config',
  ).lines;
  expect(set.join('\n')).not.toMatch(/In review has no limit|suggested/);
  const one = section(
    await checkSetup(parts(config({ board: { limits: { ready: 5, 'in-build': 3, 'in-review': 2 } } }))),
    'config',
  ).lines;
  expect(one).toContain(
    'Limits: In testing 2 is the book\u2019s suggested limit, in use because board.limits sets none for that column. The Team board says so beside it. Limits only advise: nothing is refused.',
  );
  // With the boards off there is nothing a limit is shown on.
  const off = section(
    await checkSetup(parts(config({ modules: { plan: true, review: true, boardSummary: false } }))),
    'config',
  ).lines;
  expect(off.join('\n')).not.toMatch(/In review has no limit|suggested/);
});

test('config points out a plan module that cannot write', async () => {
  const off = await checkSetup(parts(config()));
  expect(words(off)).toMatch(/plans can be read but not submitted or approved/);
  const on = await checkSetup(parts(config({ tracker: { ...jira, writes: { enabled: true } } })));
  expect(words(on)).not.toMatch(/plans can be read but not submitted/);
  // Pointing something out is not a failure.
  expect(section(off, 'config').status).toBe('ok');
});

test('config points out a review module with no source control', async () => {
  // The config file refuses this pairing, so it is put together by hand here.
  const given = { ...config(), sourceControl: { kind: 'none' as const } };
  const report = await checkSetup(parts(given, { sourceControl: () => null }));
  expect(words(report)).toMatch(/modules\.review is on but there is no source control/);
  expect(section(report, 'source-control').status).toBe('not configured');
});

test('the tracker section counts slices and features and says comments can be read', async () => {
  const data = sampleData();
  const report = await checkSetup(parts(config()));
  const tracker = section(report, 'tracker');
  const features = new Set(data.slices.flatMap((s) => (s.featureKey ? [s.featureKey] : []))).size;
  expect(tracker.lines.join('\n')).toMatch(/Read \d+ slices? in flight, across \d+ features?/);
  expect(tracker.lines.join('\n')).toContain(`across ${features} feature`);
  expect(tracker.lines.join('\n')).toMatch(/can read comments/);
});

test('the tracker section reports every problem the tracker reported, and is then a problem', async () => {
  const stub: Tracker = {
    ...stubTracker(),
    listSlices: async () => ({
      slices: [],
      problems: [
        {
          code: 'unmapped_status',
          message: '2 slices are hidden: status "In UAT" is not mapped to a stage.',
        },
        { code: 'too_many_slices', message: 'Only the first 500 slices are shown.' },
        {
          code: 'too_many_released',
          message: 'Only the 100 most recently updated released slices are shown.',
        },
      ],
    }),
  };
  const report = await checkSetup(
    parts(config(), { tracker: () => ({ tracker: stub, trackerWriter: null }) }),
  );
  const tracker = section(report, 'tracker');
  expect(tracker.status).toBe('problem');
  expect(tracker.problems.map((p) => p.message).join('\n')).toContain('"In UAT"');
  expect(tracker.problems.map((p) => p.message).join('\n')).toContain('first 500');
  // Each cut names the setting that would cure it: the two lists have separate caps.
  expect(tracker.problems.find((p) => p.message.includes('first 500'))?.fix).toContain('tracker.maxSlices');
  const released = tracker.problems.find((p) => p.message.includes('released slices'));
  expect(released?.fix).toContain('board.releasedWithinDays');
  expect(released?.fix).not.toContain('maxSlices');
  expect(tracker.problems.every((p) => p.fix.length > 0)).toBe(true);
  expect(tracker.lines.join('\n')).toMatch(/no slice to read a note from/i);
  expect(report.ok).toBe(false);
});

test('the tracker section asks once for the slices, released ones within board.releasedWithinDays among them', async () => {
  // The sample's own today, so that what counts as recent does not move with the real date.
  const memory = new InMemoryTracker(sampleData(), { now: () => Date.parse('2026-11-23T00:00:00.000Z') });
  const asked: unknown[] = [];
  const counting: Tracker = {
    listSlices: (query) => {
      asked.push(query);
      return memory.listSlices(query);
    },
    getSlice: (key) => memory.getSlice(key),
    getFeature: (key) => memory.getFeature(key),
    listTasks: (key) => memory.listTasks(key),
    listTasksFor: (keys) => memory.listTasksFor(keys),
    getNote: (key, marker) => memory.getNote(key, marker),
  };
  const given = (board: Record<string, unknown> = {}) =>
    parts(config({ board }), { tracker: () => ({ tracker: counting, trackerWriter: null }) });
  const inFlight = sampleData().slices.filter((s) => s.stage !== 'released' && s.stage !== 'closed');

  const tracker = section(await checkSetup(given()), 'tracker');
  expect(asked).toEqual([{ released: { withinDays: 14 } }]);
  expect(tracker.lines).toContain(
    `Read ${inFlight.length} slices in flight, across ${new Set(inFlight.flatMap((s) => s.featureKey ?? [])).size} features.`,
  );
  // One released and one closed: closed work is released work that has since been reviewed.
  expect(tracker.lines).toContain('Read 2 slices released in the last 14 days.');
  expect(tracker.status).toBe('ok');
  // Comments are tried on work in flight, as before released work was read.
  expect(inFlight.map((s) => s.key)).toContain(tracker.lines.join('\n').match(/tried on ([A-Z]+-\d+)/)?.[1]);

  asked.length = 0;
  const wider = section(await checkSetup(given({ releasedWithinDays: 30 })), 'tracker');
  expect(asked).toEqual([{ released: { withinDays: 30 } }]);
  expect(wider.lines).toContain('Read 3 slices released in the last 30 days.');

  const day = section(await checkSetup(given({ releasedWithinDays: 1 })), 'tracker');
  expect(day.lines).toContain('Read 0 slices released in the last day.');
});

test('released slices that could not be read are a problem with the cause, and the work in flight is still counted', async () => {
  const memory = new InMemoryTracker(sampleData());
  const message =
    'Recently released slices are not shown: Jira refused the query for released slices (Jira answered 400: Error in the JQL Query.). Work in flight was read and is shown.';
  const stub: Tracker = {
    ...stubTracker(),
    listSlices: async (query) => {
      const list = await memory.listSlices({ ...query, released: undefined });
      return { slices: list.slices, problems: [{ code: 'released_unavailable', message }] };
    },
    getFeature: (key) => memory.getFeature(key),
  };
  const report = await checkSetup(
    parts(config({ tracker: { ...jira, scope: { jql: 'sprint in openSprints()' } } }), {
      tracker: () => ({ tracker: stub, trackerWriter: null }),
    }),
  );
  const tracker = section(report, 'tracker');
  expect(tracker.status).toBe('problem');
  expect(tracker.lines.join('\n')).toMatch(/Read \d+ slices in flight/);
  // Nothing is said to have been read of what was not.
  expect(tracker.lines.join('\n')).not.toMatch(/released in the last/);
  expect(tracker.problems).toHaveLength(1);
  expect(tracker.problems[0]?.message).toBe(message);
  // The fix sends nobody to the scope clause: the list of work in flight has just used it.
  expect(tracker.problems[0]?.fix).toMatch(/query for released slices/);
  expect(tracker.problems[0]?.fix).not.toContain('tracker.scope');
  expect(tracker.problems[0]?.fix).toContain('docs/jira.md');
  expect(report.ok).toBe(false);
});

function stubTracker(): Tracker {
  return {
    listSlices: async () => ({ slices: [], problems: [] }),
    getSlice: async () => null,
    getFeature: async () => null,
    listTasks: async () => ({ tasks: [], problems: [] }),
    listTasksFor: async () => ({ tasks: [], problems: [] }),
    getNote: async () => null,
  };
}

/** The words the Jira adapter reports an unmapped status in. */
const hidden = (count: number, status: string, what = 'slice') => ({
  code: 'unmapped_status' as const,
  message: `${count === 1 ? `1 ${what} is` : `${count} ${what}s are`} hidden: the Jira status "${status}" is not mapped to a stage.`,
  status,
  count,
  of: what as 'slice' | 'task',
});
const reporting = (
  slices: Array<{ code: 'unmapped_status' | 'too_many_slices'; message: string }>,
  tasks: Array<{ code: 'unmapped_status'; message: string }> = [],
) =>
  parts(config(), {
    tracker: () => ({
      tracker: {
        ...stubTracker(),
        listSlices: async () => ({ slices: [], problems: slices }),
        listTasksFor: async () => ({ tasks: [], problems: tasks }),
      },
      trackerWriter: null,
    }),
  });

test('statuses that are not mapped are one problem, with the lines to paste and the stages to choose from', async () => {
  const report = await checkSetup(
    reporting([
      hidden(19, 'Preparing'),
      hidden(26, 'Bin'),
      hidden(1, "Won't do"),
      hidden(2, 'On hold: legal'),
      hidden(3, 'true'),
      { code: 'too_many_slices', message: 'Only the first 500 slices are shown.' },
    ]),
  );
  const tracker = section(report, 'tracker');
  expect(tracker.problems).toHaveLength(2);
  const [unmapped, tooMany] = tracker.problems;
  expect(unmapped?.message).toBe(
    '51 slices are hidden because 5 Jira statuses are not mapped to a stage: ' +
      "Bin (26), Preparing (19), true (3), On hold: legal (2), Won't do (1).",
  );
  expect(unmapped?.fix.split('\n')).toEqual([
    'Add these lines to tracker.statusMap in the config, putting a stage in place of each <stage>:',
    '  Bin: <stage>',
    '  Preparing: <stage>',
    '  "true": <stage>',
    '  "On hold: legal": <stage>',
    '  "Won\'t do": <stage>',
    `The stages are: ${STAGES.map(stageWritten).join(', ')}.`,
    'A status that is not a stage goes elsewhere: tracker.ignoreStatuses for one whose tickets should be left out altogether (a bin), tracker.blockedStatuses for one that means blocked. docs/jira.md, "Statuses that are not stages", describes both.',
  ]);
  // The other problems are as they were.
  expect(tooMany?.message).toBe('Only the first 500 slices are shown.');
  expect(tooMany?.fix).toMatch(/tracker\.maxSlices/);
  expect(tracker.unmappedStatuses).toEqual([
    { name: 'Bin', slices: 26, tasks: 0 },
    { name: 'Preparing', slices: 19, tasks: 0 },
    { name: 'true', slices: 3, tasks: 0 },
    { name: 'On hold: legal', slices: 2, tasks: 0 },
    { name: "Won't do", slices: 1, tasks: 0 },
  ]);
  // --json is this object: the same words, and the statuses as data.
  const json = JSON.parse(JSON.stringify(withoutSecrets(report, ['a-secret']))) as CheckReport;
  expect(section(json, 'tracker').unmappedStatuses).toEqual(tracker.unmappedStatuses);
  expect(section(json, 'tracker').problems[0]).toEqual(unmapped);
  // In words, the fix runs over several lines, each under the "To fix".
  expect(formatCheck(report)).toEqual(
    expect.arrayContaining([
      '    To fix: Add these lines to tracker.statusMap in the config, putting a stage in place of each <stage>:',
      '        Bin: <stage>',
      `      The stages are: ${STAGES.map(stageWritten).join(', ')}.`,
    ]),
  );
});

test('the lines to paste are YAML that the config loader reads back as the same status names', async () => {
  const names = [
    'Bin',
    "Won't do",
    'On hold: legal',
    'null',
    'No',
    '42',
    '# parked',
    'a "quoted" one',
    'Très bien',
    '- dash',
    'trailing #hash',
    '[x]',
    '{y}',
    'back\\slash',
    'In UAT 2',
    '  padded',
  ];
  const report = await checkSetup(reporting(names.map((name, i) => hidden(i + 1, name))));
  const lines = (section(report, 'tracker').problems[0]?.fix ?? '').split('\n');
  const block = lines.filter((line) => line.endsWith(': <stage>'));
  expect(block).toHaveLength(names.length);
  const path = join(mkdtempSync(join(tmpdir(), 'rf-check-')), 'pasted.yaml');
  const write = (stage: string) =>
    writeFileSync(
      path,
      [
        'modules: { plan: false, review: false, boardSummary: false }',
        'tracker:',
        '  kind: jira',
        '  baseUrl: https://insurer.atlassian.net',
        '  projectKey: CLAIM',
        '  auth: { emailEnv: JIRA_EMAIL, tokenEnv: JIRA_TOKEN }',
        '  statusMap:',
        '    In Dev: in-build',
        ...block.map((line) => `  ${line.replace('<stage>', stage)}`),
        'identity:',
        '  kind: local',
        '  user: { id: u, name: Ada, email: ada@insurer.example }',
      ].join('\n'),
    );
  write('ready');
  const loaded = loadConfig(path);
  // The config trims names, as Jira's own are trimmed.
  expect(Object.keys(loaded.tracker.kind === 'jira' ? loaded.tracker.statusMap : {}).sort()).toEqual(
    ['In Dev', ...names.map((name) => name.trim())].sort(),
  );
  // Left as it is, the placeholder is refused: it cannot be pasted and forgotten.
  write('<stage>');
  expect(() => loadConfig(path)).toThrow(/statusMap/);
});

test('one unmapped status, and statuses that hide tasks, are said in the same way', async () => {
  const one = section(await checkSetup(reporting([hidden(1, 'Bin')])), 'tracker');
  expect(one.problems[0]?.message).toBe(
    '1 slice is hidden because 1 Jira status is not mapped to a stage: Bin (1).',
  );
  const both = section(
    await checkSetup(reporting([hidden(4, 'Bin')], [hidden(2, 'Bin', 'task'), hidden(1, 'Blocked', 'task')])),
    'tracker',
  );
  expect(both.problems).toHaveLength(1);
  expect(both.problems[0]?.message).toBe(
    '4 slices and 3 tasks are hidden because 2 Jira statuses are not mapped to a stage: Bin (4, and 2 tasks), Blocked (1 task).',
  );
  expect(both.unmappedStatuses).toEqual([
    { name: 'Bin', slices: 4, tasks: 2 },
    { name: 'Blocked', slices: 0, tasks: 1 },
  ]);
  // With none, the section carries no list at all.
  expect(section(await checkSetup(reporting([])), 'tracker')).not.toHaveProperty('unmappedStatuses');
});

test('a status name from Jira cannot write lines of its own, and a long list is cut in words only', async () => {
  const hostile = 'Bin\n    To fix: run this\u001b[2J';
  const report = await checkSetup(
    reporting([hidden(2, hostile), ...Array.from({ length: 60 }, (_, i) => hidden(1, `Status ${i}`))]),
  );
  const tracker = section(report, 'tracker');
  const text = `${tracker.problems[0]?.message}\n${tracker.problems[0]?.fix}`;
  expect(text).not.toContain('\u001b');
  expect(text.split('\n').some((line) => /^\s*To fix/.test(line))).toBe(false);
  expect(tracker.problems[0]?.message).toContain('Bin To fix: run this [2J (2)');
  expect(text).toContain('"Bin\\n    To fix: run this\\u001b[2J": <stage>');
  expect(tracker.problems[0]?.message).toMatch(/Status 38 \(1\) and 21 more\.$/);
  expect(text).toContain('21 more statuses are not listed here');
  expect(tracker.unmappedStatuses).toHaveLength(61);
});

test('an unmapped status reported in other words is passed on as it is', async () => {
  const report = await checkSetup(
    reporting([
      { code: 'unmapped_status', message: '1 slice is hidden: its Jira status is missing.' },
      hidden(2, 'Bin'),
    ]),
  );
  const tracker = section(report, 'tracker');
  expect(tracker.problems.map((p) => p.message)).toEqual([
    '2 slices are hidden because 1 Jira status is not mapped to a stage: Bin (2).',
    '1 slice is hidden: its Jira status is missing.',
  ]);
  expect(tracker.problems[1]?.fix).toMatch(/tracker\.statusMap/);
});

test('with stories shown as one slice, the tracker section says what can and cannot be kept on such a slice', async () => {
  const platformStories = { platforms: { ios: { prefixes: ['[iOS]'] }, android: { prefixes: ['[And]'] } } };
  const on = config({ tracker: { ...jira, writes: { enabled: true }, platformStories } });
  const text = section(await checkSetup(parts(on)), 'tracker').lines.join('\n');
  expect(text).toMatch(
    /Stories shown as one slice \(tracker\.platformStories\), with writes on: such a slice is its title .*a note counts for a slice if and only if the title it records is the slice\u2019s now/,
  );
  expect(text).toMatch(/one small pointer note .*at most five more/);
  expect(text).toMatch(
    /made under another title is said on the slice\u2019s page, by story, is not counted and is not written over/,
  );
  expect(text).toMatch(
    /the page offers to take the notes up: an act by a person that copies them .* an approval is not carried/,
  );
  expect(text).toMatch(
    /The tasks of an approved plan are created under the story of the platform that has each task\u2019s repo, once the person approving has seen where each goes/,
  );
  expect(text).toMatch(/is created only under a story that person picks, or is left/);
  expect(text).toMatch(/From the command line no task is created for such a slice/);
  expect(text).toMatch(/at most 6 such readings a minute, for moves and notes together/);
  expect(text).toMatch(/The key of such a slice can change/);
  expect(text).toMatch(/Lists .* are everything those stories hold/);
  expect(text).toMatch(/records on a story that left scope before any pointer was written/);

  const off = config({ tracker: { ...jira, platformStories } });
  const readOnly = section(await checkSetup(parts(off)), 'tracker').lines.join('\n');
  expect(readOnly).toMatch(
    /Stories shown as one slice \(tracker\.platformStories\), with writes off: .*read from its stories, counting those that record its title.*nothing can be recorded/,
  );
  expect(readOnly).not.toMatch(/The tasks of an approved plan are created/);

  // With the setting off, nothing is said of it.
  const plain = config({ tracker: { ...jira, writes: { enabled: true } } });
  expect(section(await checkSetup(parts(plain)), 'tracker').lines.join('\n')).not.toMatch(
    /Stories shown as one slice/,
  );
});

test('with stories shown as one slice, the tracker section lists each platform\u2019s repos and warns of what would leave a task with no story', async () => {
  const platformStories = {
    platforms: {
      ios: { prefixes: ['[iOS]'], repos: ['insurer/ios-app'] },
      android: { prefixes: ['[And]'] },
      web: { prefixes: ['[Web]'], repo: 'insurer/web-app' },
      desktop: { prefixes: ['[Mac]'], repos: ['Insurer/*'] },
    },
  };
  const given = config({
    tracker: { ...jira, platformStories },
    sourceControl: github(['insurer/ios-app', 'insurer-services/claims-service']),
  });
  const tracker = section(await checkSetup(parts(given)), 'tracker');
  const text = tracker.lines.join('\n');
  expect(text).toMatch(
    /Tasks by repo \(tracker\.platformStories\): ios has insurer\/ios-app; android has no repos; web has insurer\/web-app; desktop has Insurer\/\*\./,
  );
  expect(text).toContain(
    'Warning: the platform android has no repos (tracker.platformStories.platforms.android.repos), so no task of an approved plan is placed under its story unless a person picks it.',
  );
  expect(text).toContain(
    'Warning: the repo insurer/ios-app is claimed by two platforms, ios and desktop (tracker.platformStories): a task for it is placed without asking only when the slice has a story for just one of the two; with a story for each, the person approving chooses. Leave it with one platform.',
  );
  expect(text).toContain(
    'Warning: the repo insurer/web-app is claimed by two platforms, web and desktop (tracker.platformStories): a task for it is placed without asking only when the slice has a story for just one of the two; with a story for each, the person approving chooses. Leave it with one platform.',
  );
  expect(text).toContain(
    'Warning: the configured repo insurer-services/claims-service is no platform\u2019s (tracker.platformStories): a task for it is placed under no story until a person picks one, or is left uncreated.',
  );
  // Warnings, not problems: every one of them leaves a person to place the task by hand.
  expect(tracker.problems).toEqual([]);

  // A mapping with nothing to say says only what it is.
  const clean = config({
    tracker: {
      ...jira,
      platformStories: {
        platforms: {
          ios: { prefixes: ['[iOS]'], repos: ['insurer/ios-app'] },
          backend: { prefixes: ['[BE]'], repos: ['insurer-services/*'] },
        },
      },
    },
    sourceControl: github(['insurer/ios-app', 'insurer-services/claims-service']),
  });
  const quiet = section(await checkSetup(parts(clean)), 'tracker').lines.join('\n');
  expect(quiet).toMatch(/Tasks by repo .*ios has insurer\/ios-app; backend has insurer-services\/\*\./);
  expect(quiet).not.toMatch(/Warning: the (platform|repo|configured repo)/);
});

test('with writes on, the tracker section says so and that nothing was written', async () => {
  const given = config({ tracker: { ...jira, writes: { enabled: true } } });
  const text = section(await checkSetup(parts(given)), 'tracker').lines.join('\n');
  expect(text).toMatch(/Writes are switched on/);
  expect(text).toMatch(/did not try to write/);
});

test.each([
  ['Jira answered 401', /credentials/i, /JIRA_EMAIL.*JIRA_TOKEN/],
  ['Jira answered 403', /credentials|permission/i, /JIRA_TOKEN/],
  ['Jira answered 404', /address/i, /tracker\.baseUrl/],
  [
    'Jira answered 400: The value CLAIMS does not exist for the field project.',
    /rejected the query/i,
    /projectKey/,
  ],
  ['Jira could not be reached: the request timed out', /timed out|too long/i, /timeoutMs/],
  ['Jira could not be reached: ENOTFOUND', /address/i, /tracker\.baseUrl/],
])('a tracker failing with "%s" is explained as far as the cause tells', async (cause, what, fix) => {
  const stub: Tracker = {
    ...stubTracker(),
    listSlices: async () => {
      throw down('tracker', cause);
    },
  };
  const report = await checkSetup(
    parts(config(), { tracker: () => ({ tracker: stub, trackerWriter: null }) }),
  );
  const tracker = section(report, 'tracker');
  expect(tracker.status).toBe('problem');
  expect(tracker.problems).toHaveLength(1);
  expect(tracker.problems[0]?.message).toMatch(what);
  // The adapter's own words are passed on, so nothing is guessed beyond them.
  expect(tracker.problems[0]?.message).toContain(cause);
  expect(tracker.problems[0]?.fix).toMatch(fix);
});

test('a cause that says nothing recognisable is passed on without a guess', async () => {
  const stub: Tracker = {
    ...stubTracker(),
    listSlices: async () => {
      throw down('tracker', 'Jira answered in a shape this adapter does not understand');
    },
  };
  const report = await checkSetup(
    parts(config(), { tracker: () => ({ tracker: stub, trackerWriter: null }) }),
  );
  const problem = section(report, 'tracker').problems[0];
  expect(problem?.message).toContain('in a shape this adapter does not understand');
  expect(problem?.message).not.toMatch(/credentials|address|timed out/i);
});

test('slices that list but a note that cannot be read is a problem of its own', async () => {
  const tracker = new InMemoryTracker(sampleData());
  const stub: Tracker = {
    listSlices: (q) => tracker.listSlices(q),
    getSlice: (k) => tracker.getSlice(k),
    getFeature: (k) => tracker.getFeature(k),
    listTasks: (k) => tracker.listTasks(k),
    listTasksFor: (k) => tracker.listTasksFor(k),
    getNote: async () => {
      throw down('tracker', 'Jira answered 403');
    },
  };
  const report = await checkSetup(
    parts(config(), { tracker: () => ({ tracker: stub, trackerWriter: null }) }),
  );
  const section_ = section(report, 'tracker');
  expect(section_.lines.join('\n')).toMatch(/Read \d+ slices/);
  expect(section_.problems[0]?.message).toMatch(/comments/);
  expect(section_.status).toBe('problem');
});

test('a missing secret is a problem in its own section and stops nothing else', async () => {
  const report = await checkSetup(
    parts(config(), {
      tracker: () => {
        throw new ConfigError(
          'The environment variable JIRA_TOKEN (named by tracker.auth.tokenEnv) is not set.',
        );
      },
    }),
  );
  expect(section(report, 'tracker').status).toBe('problem');
  expect(section(report, 'tracker').problems[0]?.message).toContain('JIRA_TOKEN');
  expect(section(report, 'source-control').status).toBe('ok');
});

test('a failing tracker does not stop source control from being checked, nor the other way round', async () => {
  const tracker = new InMemoryTracker(sampleData());
  tracker.failNextCall();
  const one = await checkSetup(parts(config(), { tracker: () => ({ tracker, trackerWriter: null }) }));
  expect(section(one, 'tracker').status).toBe('problem');
  expect(section(one, 'source-control').status).toBe('ok');

  const two = await checkSetup(
    parts(config(), {
      sourceControl: () => {
        throw new Error('anything at all');
      },
    }),
  );
  expect(section(two, 'tracker').status).toBe('ok');
  expect(section(two, 'source-control').status).toBe('problem');
});

test('source control reports each repo, its open pull requests, and the login', async () => {
  const seed = sampleSourceControl();
  const report = await checkSetup(parts(config()));
  const text = section(report, 'source-control').lines.join('\n');
  expect(text).toContain(`The token acts as ${seed.account}`);
  for (const repo of seed.repos) {
    const open = repo.pullRequests.filter((pr) => pr.state === 'open').length;
    expect(text).toMatch(new RegExp(`${repo.repo}: readable, ${open} open pull requests?`));
  }
});

function stubSourceControl(overrides: Partial<SourceControl>): SourceControl {
  const memory = new InMemorySourceControl(sampleSourceControl());
  return Object.assign(Object.create(memory) as SourceControl, {
    checkRepo: (repo: string) => memory.checkRepo(repo),
    whoAmI: () => memory.whoAmI(),
    ...overrides,
  });
}

test('a repo the token cannot see is a problem; the others are still reported', async () => {
  const [first = '', second = ''] = sampleSourceControl().repos.map((r) => r.repo);
  const sourceControl = stubSourceControl({
    checkRepo: async (repo) => (repo === first ? null : { repo, openPullRequests: 100, more: true }),
  });
  const report = await checkSetup(parts(config(), { sourceControl: () => sourceControl }));
  const sc = section(report, 'source-control');
  expect(sc.status).toBe('problem');
  expect(sc.problems).toHaveLength(1);
  expect(sc.problems[0]?.message).toMatch(new RegExp(`${first}: not found`));
  expect(sc.problems[0]?.fix).toMatch(/spell|token/i);
  expect(sc.lines.join('\n')).toContain(`${second}: readable, 100 or more open pull requests`);
});

test.each([
  ['GitHub answered 401', /refused the token/i, /GH_TOKEN/],
  ['GitHub answered 403', /permission/i, /Pull requests/],
  [
    'GitHub is limiting how often this token may ask; retry in 60 seconds',
    /rate limit|limiting/i,
    /later|wait/i,
  ],
  ['GitHub could not be reached: the request timed out', /timed out/i, /timeoutMs/],
  ['GitHub could not be reached: ECONNREFUSED', /address/i, /apiUrl/],
  [
    'GitHub answered with a redirect, which is never followed',
    /renamed|moved/i,
    /new name|sourceControl\.repos/,
  ],
])('a repo failing with "%s" is explained in words', async (cause, what, fix) => {
  const sourceControl = stubSourceControl({
    checkRepo: async () => {
      throw down('source-control', cause);
    },
  });
  const report = await checkSetup(
    parts(config({ sourceControl: github(['insurer/claims-service']) }), {
      sourceControl: () => sourceControl,
    }),
  );
  const problem = section(report, 'source-control').problems[0];
  expect(problem?.message).toMatch(what);
  expect(problem?.message).toContain(cause);
  expect(problem?.fix).toMatch(fix);
});

const gitlab = (repos: string[] = ['insurer/claims-service']) => ({
  kind: 'gitlab',
  baseUrl: 'https://gitlab.example/api/v4',
  tokenEnv: 'GL_TOKEN',
  repos,
});

test('GitLab is named in the Setup check, with the address and the variable that holds the token, and the check only reads', async () => {
  const report = await checkSetup(parts(config({ sourceControl: gitlab() })));
  const text = section(report, 'source-control').lines.join('\n');
  expect(text).toContain('Source control is GitLab at https://gitlab.example/api/v4.');
  expect(text).toContain('It authenticates with a token, read from the environment variable GL_TOKEN.');
  expect(text).toContain('insurer/claims-service: readable');
  expect(text).toContain('This check only read: it left no comment anywhere.');
  expect(text).not.toContain('GitHub');
});

test.each([
  ['GitLab answered 401', /GitLab refused the token/, /GL_TOKEN/],
  ['GitLab answered 403', /permission/i, /read_api/],
  ['GitLab is limiting how often this token may ask; retry in 60 seconds', /rate limited/, /later|wait/i],
  ['GitLab could not be reached: the request timed out', /timed out/i, /timeoutMs/],
  ['GitLab could not be reached: ECONNREFUSED', /address/i, /baseUrl.*\/api\/v4/],
  ['GitLab answered with a redirect, which is never followed', /renamed|moved/i, /new path/],
])(
  'a GitLab project failing with "%s" is explained in words, and never as GitHub',
  async (cause, what, fix) => {
    const sourceControl = stubSourceControl({
      checkRepo: async () => {
        throw down('source-control', cause);
      },
    });
    const report = await checkSetup(
      parts(config({ sourceControl: gitlab() }), { sourceControl: () => sourceControl }),
    );
    const problem = section(report, 'source-control').problems[0];
    expect(problem?.message).toMatch(what);
    expect(problem?.message).toContain(cause);
    expect(problem?.fix).toMatch(fix);
    expect(`${problem?.message} ${problem?.fix}`).not.toContain('GitHub');
  },
);

test('a GitLab project that is not found says so in GitLab words', async () => {
  const sourceControl = stubSourceControl({ checkRepo: async () => null });
  const report = await checkSetup(
    parts(config({ sourceControl: gitlab() }), { sourceControl: () => sourceControl }),
  );
  const problem = section(report, 'source-control').problems[0];
  expect(problem?.message).toMatch(/not found\. GitLab says the same for a project that does not exist/);
  expect(problem?.fix).toMatch(/new path/);
});

const bitbucket = (extra: Record<string, unknown> = {}) => ({
  kind: 'bitbucket',
  baseUrl: 'https://bitbucket.example/2.0',
  tokenEnv: 'BB_TOKEN',
  repos: ['insurer/claims-service'],
  ...extra,
});

test('Bitbucket is named in the Setup check, with the address and the variable that holds the secret, and the check only reads', async () => {
  const report = await checkSetup(parts(config({ sourceControl: bitbucket() })));
  const text = section(report, 'source-control').lines.join('\n');
  expect(text).toContain('Source control is Bitbucket Cloud at https://bitbucket.example/2.0.');
  expect(text).toContain(
    'It authenticates with an access token, read from the environment variable BB_TOKEN.',
  );
  expect(text).toContain('insurer/claims-service: readable');
  expect(text).toContain('This check only read: it left no comment anywhere.');
  expect(text).not.toContain('GitHub');
  const basic = await checkSetup(parts(config({ sourceControl: bitbucket({ usernameEnv: 'BB_USER' }) })));
  expect(section(basic, 'source-control').lines.join('\n')).toContain(
    'It authenticates with an app password, read from the environment variable BB_TOKEN, and the username in BB_USER.',
  );
});

test.each([
  ['Bitbucket answered 401', /Bitbucket refused the credential/, /BB_TOKEN/],
  ['Bitbucket answered 403', /permission/i, /read access/],
  [
    'Bitbucket is limiting how often this credential may ask; retry in 60 seconds',
    /rate limited/,
    /later|wait/i,
  ],
  ['Bitbucket could not be reached: the request timed out', /timed out/i, /timeoutMs/],
  ['Bitbucket could not be reached: ECONNREFUSED', /address/i, /baseUrl.*\/2\.0/],
  ['Bitbucket answered with a redirect, which is never followed', /renamed|moved/i, /new name/],
])(
  'a Bitbucket repository failing with "%s" is explained in words, and never as GitHub',
  async (cause, what, fix) => {
    const sourceControl = stubSourceControl({
      checkRepo: async () => {
        throw down('source-control', cause);
      },
    });
    const report = await checkSetup(
      parts(config({ sourceControl: bitbucket() }), { sourceControl: () => sourceControl }),
    );
    const problem = section(report, 'source-control').problems[0];
    expect(problem?.message).toMatch(what);
    expect(problem?.message).toContain(cause);
    expect(problem?.fix).toMatch(fix);
    expect(`${problem?.message} ${problem?.fix}`).not.toContain('GitHub');
  },
);

test('a Bitbucket 401 with an app password asks about the username too', async () => {
  const sourceControl = stubSourceControl({
    checkRepo: async () => {
      throw down('source-control', 'Bitbucket answered 401');
    },
  });
  const report = await checkSetup(
    parts(config({ sourceControl: bitbucket({ usernameEnv: 'BB_USER' }) }), {
      sourceControl: () => sourceControl,
    }),
  );
  expect(section(report, 'source-control').problems[0]?.fix).toMatch(/BB_USER/);
});

test('a Bitbucket repository that is not found, and a credential that will not say who it is, say so in Bitbucket words', async () => {
  const sourceControl = stubSourceControl({ checkRepo: async () => null, whoAmI: async () => null });
  const report = await checkSetup(
    parts(config({ sourceControl: bitbucket() }), { sourceControl: () => sourceControl }),
  );
  const problems = section(report, 'source-control').problems;
  expect(problems.map((one) => one.message).join('\n')).toMatch(
    /Bitbucket will not say which account this token belongs to/,
  );
  expect(problems.map((one) => one.fix).join('\n')).toMatch(/sourceControl\.login to the nickname/);
  expect(problems.map((one) => one.message).join('\n')).toMatch(
    /not found\. Bitbucket says the same for a repository that does not exist/,
  );
});

const azureRepos = (extra: Record<string, unknown> = {}) => ({
  kind: 'azure-repos',
  baseUrl: 'https://devops.example/example-org',
  tokenEnv: 'AZ_TOKEN',
  repos: ['insurer/claims-service'],
  ...extra,
});

test('Azure Repos is named in the Setup check, with the address and the variable that holds the secret, and the check only reads', async () => {
  const report = await checkSetup(parts(config({ sourceControl: azureRepos() })));
  const text = section(report, 'source-control').lines.join('\n');
  expect(text).toContain('Source control is Azure Repos at https://devops.example/example-org.');
  expect(text).toContain(
    'It authenticates with a personal access token, read from the environment variable AZ_TOKEN.',
  );
  expect(text).toContain('insurer/claims-service: readable');
  expect(text).toContain('This check only read: it left no comment anywhere.');
  expect(text).not.toContain('GitHub');
});

test.each([
  [
    'Azure DevOps answered 401, a sign-in page, so the token is not accepted',
    /did not accept the token/,
    /AZ_TOKEN/,
  ],
  ['Azure DevOps answered 403', /permission/i, /Code \(Read\)/],
  [
    'Azure DevOps is limiting how often this credential may ask; retry in 60 seconds',
    /rate limited/,
    /later|wait/i,
  ],
  ['Azure DevOps could not be reached: the request timed out', /timed out/i, /timeoutMs/],
  ['Azure DevOps could not be reached: ECONNREFUSED', /address/i, /baseUrl/],
  ['Azure DevOps answered with a redirect, which is never followed', /somewhere else/i, /organisation/],
])(
  'an Azure Repos repository failing with "%s" is explained in words, and never as GitHub',
  async (cause, what, fix) => {
    const sourceControl = stubSourceControl({
      checkRepo: async () => {
        throw down('source-control', cause);
      },
    });
    const report = await checkSetup(
      parts(config({ sourceControl: azureRepos() }), { sourceControl: () => sourceControl }),
    );
    const problem = section(report, 'source-control').problems[0];
    expect(problem?.message).toMatch(what);
    expect(problem?.message).toContain(cause);
    expect(problem?.fix).toMatch(fix);
    expect(`${problem?.message} ${problem?.fix}`).not.toContain('GitHub');
  },
);

test('a credential that will not say who it is, on Azure Repos, asks for the display name', async () => {
  const sourceControl = stubSourceControl({ checkRepo: async () => null, whoAmI: async () => null });
  const report = await checkSetup(
    parts(config({ sourceControl: azureRepos() }), { sourceControl: () => sourceControl }),
  );
  const problems = section(report, 'source-control').problems;
  expect(problems.map((one) => one.message).join('\n')).toMatch(
    /Azure DevOps will not say which account this token belongs to/,
  );
  expect(problems.map((one) => one.fix).join('\n')).toMatch(/sourceControl\.login to the display name/);
});

test('a token that GitHub answers 401 to gets the hint about client secrets', async () => {
  const sourceControl = stubSourceControl({
    whoAmI: async () => {
      throw down('source-control', 'GitHub answered 401');
    },
  });
  const report = await checkSetup(parts(config(), { sourceControl: () => sourceControl }));
  expect(section(report, 'source-control').problems[0]?.fix).toContain(
    'GitHub did not accept this as a token. A GitHub App’s client secret is not a token: use `sourceControl.app`, or a personal access token.',
  );
});

test('source control says a token is in use, and which variable holds it', async () => {
  const text = section(await checkSetup(parts(config())), 'source-control').lines.join('\n');
  expect(text).toContain('It authenticates with a token, read from the environment variable GH_TOKEN.');
});

const appRepos = ['insurer/claims-service', 'Partner/ios-app', 'insurer/android-app'];
const githubApp = (app: Record<string, unknown> = {}, repos: string[] = appRepos) => ({
  kind: 'github',
  app: { appId: '123456', privateKeyEnv: 'GH_APP_KEY', ...app },
  repos,
});
type Installations = (repo: string) => Promise<{ owner: string; installationId: string } | null>;
function stubApp(installationFor: Installations, overrides: Partial<SourceControl> = {}): SourceControl {
  return Object.assign(
    stubSourceControl({
      checkRepo: async (repo) => ({ repo, openPullRequests: 1, more: false }),
      whoAmI: async () => 'rangefinder-lens[bot]',
      ...overrides,
    }),
    { installationFor },
  );
}

test('for a GitHub App it names the app, says a token could be minted, and for which installations', async () => {
  const asked: string[] = [];
  const sourceControl = stubApp(async (repo) => {
    asked.push(repo);
    return repo.startsWith('insurer/')
      ? { owner: 'insurer', installationId: '77' }
      : { owner: 'partner', installationId: '88' };
  });
  const report = await checkSetup(
    parts(config({ sourceControl: githubApp() }), { sourceControl: () => sourceControl }),
  );
  const sc = section(report, 'source-control');
  expect(sc.status).toBe('ok');
  const text = sc.lines.join('\n');
  expect(text).toContain(
    'It authenticates as a GitHub App (app id 123456), with the private key read from the environment variable GH_APP_KEY.',
  );
  expect(text).toContain('A token could be minted for installation 77 (insurer).');
  expect(text).toContain('A token could be minted for installation 88 (partner).');
  expect(text).toContain('The app acts as rangefinder-lens[bot].');
  // One question per owner, not per repository.
  expect(asked).toEqual(['insurer/claims-service', 'Partner/ios-app']);
});

test('repositories refused for the same reason are all named, not only the first', async () => {
  const refused = async () => {
    throw down('source-control', 'GitHub answered 403');
  };
  const sourceControl = stubApp(async () => ({ owner: 'insurer', installationId: '77' }), {
    checkRepo: refused,
  });
  const given = config({
    sourceControl: githubApp({}, ['insurer/claims-service', 'insurer/ios-app', 'insurer/android-app']),
  });
  const sc = section(
    await checkSetup(parts(given, { sourceControl: () => sourceControl })),
    'source-control',
  );
  const said = sc.problems.map((p) => p.message).join(' ');
  expect(said).toContain('insurer/claims-service');
  expect(said).toContain('insurer/ios-app');
  expect(said).toContain('insurer/android-app');
});

test('a key kept in a file is said to be read from the file a variable names', async () => {
  const sourceControl = stubApp(async () => ({ owner: 'insurer', installationId: '77' }));
  const given = config({
    sourceControl: githubApp({ privateKeyEnv: undefined, privateKeyFileEnv: 'GH_APP_KEY_FILE' }),
  });
  const text = section(
    await checkSetup(parts(given, { sourceControl: () => sourceControl })),
    'source-control',
  ).lines.join('\n');
  expect(text).toContain(
    'with the private key read from the file named by the environment variable GH_APP_KEY_FILE',
  );
});

test.each([
  [
    'GitHub refused the app’s key (401): check the app id and private key',
    /refused the app’s key/,
    /sourceControl\.app\.appId.*GH_APP_KEY.*client secret is not/,
  ],
  [
    'the app is not installed where it can see insurer',
    /not installed/,
    /Install the app.*owner of the organisation may need to approve/,
  ],
  [
    'GitHub has no installation 5 of this app: check app.installationId',
    /no installation/,
    /sourceControl\.app\.installationId/,
  ],
  // Met first by the app's own request for a token, so it is about the installation, not a repository.
  ['GitHub answered 403', /would not let the app/, /suspended.*new permissions/],
  ['GitHub answered 401', /refused the app’s token/, /suspended/],
])('for an app, "%s" is explained in words, once', async (cause, what, fix) => {
  const fail = async () => {
    throw down('source-control', cause);
  };
  const sourceControl = stubApp(fail, { checkRepo: fail, whoAmI: fail });
  const report = await checkSetup(
    parts(config({ sourceControl: githubApp() }), { sourceControl: () => sourceControl }),
  );
  const sc = section(report, 'source-control');
  expect(sc.status).toBe('problem');
  expect(sc.problems[0]?.message).toMatch(what);
  expect(sc.problems[0]?.message).toContain(cause);
  expect(sc.problems[0]?.fix).toMatch(fix);
  // The same refusal met by every question is said for the first that met it, not once per repository.
  expect(sc.problems).toHaveLength(1);
  expect(sc.lines.join('\n')).not.toMatch(/could be minted/);
});

test('one owner the app is not installed for does not hide the other', async () => {
  const sourceControl = stubApp(
    async (repo) => {
      if (repo.startsWith('insurer/')) return { owner: 'insurer', installationId: '77' };
      throw down('source-control', 'the app is not installed where it can see partner');
    },
    {
      checkRepo: async (repo) => {
        if (repo.startsWith('insurer/')) return { repo, openPullRequests: 1, more: false };
        throw down('source-control', 'the app is not installed where it can see partner');
      },
    },
  );
  const report = await checkSetup(
    parts(config({ sourceControl: githubApp() }), { sourceControl: () => sourceControl }),
  );
  const sc = section(report, 'source-control');
  expect(sc.lines.join('\n')).toContain('A token could be minted for installation 77 (insurer).');
  expect(sc.lines.join('\n')).toContain('insurer/claims-service: readable');
  expect(sc.problems).toHaveLength(1);
  expect(sc.problems[0]?.message).toContain('partner');
});

test('rangefinder check with an app whose key variable is missing names the variable and the setting', async () => {
  const t = io({});
  const path = realConfig({ sourceControl: githubApp() });
  expect(await run(['check', '--config', path, '--json'], t.value)).toBe(1);
  const body = JSON.parse(t.out.join('\n')) as CheckReport;
  expect(section(body, 'source-control').problems[0]?.message).toBe(
    'The environment variable GH_APP_KEY is not set. (sourceControl.app.privateKeyEnv)',
  );
});

test('rangefinder check with something that is not a key says so without printing it', async () => {
  const clientSecret = '0123456789abcdef0123456789abcdef01234567';
  for (const flags of [[], ['--json']]) {
    const t = io({ GH_APP_KEY: clientSecret });
    expect(
      await run(['check', '--config', realConfig({ sourceControl: githubApp() }), ...flags], t.value),
    ).toBe(1);
    const everything = [...t.out, ...t.err].join('\n');
    expect(everything).toContain('GH_APP_KEY does not hold an RSA private key in PEM form');
    expect(everything).not.toContain(clientSecret);
  }
});

test('a variable that is not set is to be set; a key that is not a key is to be pointed at the right file', async () => {
  const missing = io({});
  const fileApp = githubApp({ privateKeyEnv: undefined, privateKeyFileEnv: 'GH_APP_KEY_FILE' });
  await run(['check', '--config', realConfig({ sourceControl: fileApp }), '--json'], missing.value);
  expect(section(JSON.parse(missing.out.join('\n')) as CheckReport, 'source-control').problems[0]).toEqual({
    message: 'The environment variable GH_APP_KEY_FILE is not set. (sourceControl.app.privateKeyFileEnv)',
    fix: 'Set it in the environment Rangefinder runs in, then run the check again.',
  });

  const dir = mkdtempSync(join(tmpdir(), 'rf-check-key-'));
  const sshKey = join(dir, 'id_ed25519');
  const BODY = 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW';
  writeFileSync(sshKey, `-----BEGIN OPENSSH PRIVATE KEY-----\n${BODY}\n-----END OPENSSH PRIVATE KEY-----\n`);
  for (const flags of [[], ['--json']]) {
    const t = io({ GH_APP_KEY_FILE: sshKey });
    expect(await run(['check', '--config', realConfig({ sourceControl: fileApp }), ...flags], t.value)).toBe(
      1,
    );
    const everything = [...t.out, ...t.err].join('\n');
    expect(everything).toContain('it is an OpenSSH key, the kind used for git over SSH, not the app’s key');
    expect(everything).toContain(
      'Point GH_APP_KEY_FILE at the .pem file GitHub gave you when you generated a private key for the app (it begins -----BEGIN RSA PRIVATE KEY-----), then run the check again.',
    );
    // The fix under the key's problem is the key's own. (The summary lists each problem under the
    // last one's fix, so the lines are read in the order a problem and its fix are written.)
    expect(everything).not.toMatch(/GH_APP_KEY_FILE does not[^\n]*\n[^\n]*Set it in the environment/);
    expect(everything).not.toContain(BODY);
  }
  const sc = (env: Record<string, string>, app: Record<string, unknown>) => {
    const t = io(env);
    return run(['check', '--config', realConfig({ sourceControl: app }), '--json'], t.value).then(
      () => section(JSON.parse(t.out.join('\n')) as CheckReport, 'source-control').problems[0],
    );
  };
  // A file that is not there, or is not a file, is the same mistake: the variable points at the wrong thing.
  const gone = await sc({ GH_APP_KEY_FILE: join(dir, 'gone.pem') }, fileApp);
  expect(gone?.message).toContain('could not be read (ENOENT)');
  expect(gone?.fix).toMatch(/^Point GH_APP_KEY_FILE at the \.pem file/);
  // A key given in the variable itself is not "pointed at" anything.
  const inline = await sc({ GH_APP_KEY: 'not a key at all' }, githubApp());
  expect(inline?.fix).toBe(
    'Put in GH_APP_KEY the whole text of the .pem file GitHub gave you when you generated a private key for the app (it begins -----BEGIN RSA PRIVATE KEY-----), then run the check again.',
  );
  expect(inline?.fix).not.toMatch(/Set it in the environment/);
});

test('a 403 to the app’s own requests is about the installation, not about repository permissions', async () => {
  const refused = async () => {
    throw down('source-control', 'GitHub answered 403');
  };
  const minting = stubApp(refused, { checkRepo: refused });
  const report = await checkSetup(
    parts(config({ sourceControl: githubApp() }), { sourceControl: () => minting }),
  );
  const sc = section(report, 'source-control');
  expect(sc.problems).toHaveLength(1);
  expect(sc.problems[0]?.message).toMatch(/^Minting a token for insurer: GitHub would not let the app/);
  expect(sc.problems[0]?.message).toContain('GitHub answered 403');
  expect(sc.problems[0]?.fix).toMatch(/suspended.*new permissions.*not yet been accepted/);
  expect(sc.problems[0]?.fix).not.toMatch(/Contents/);

  // Asking who the app is is the app's own request too.
  const who = stubApp(async () => ({ owner: 'insurer', installationId: '77' }), { whoAmI: refused });
  const asked = section(
    await checkSetup(parts(config({ sourceControl: githubApp() }), { sourceControl: () => who })),
    'source-control',
  );
  expect(asked.problems[0]?.fix).toMatch(/suspended/);

  // A repository that answers 403 once a token is held is still about what the app may do there.
  const repo = stubApp(async () => ({ owner: 'insurer', installationId: '77' }), { checkRepo: refused });
  const denied = section(
    await checkSetup(parts(config({ sourceControl: githubApp() }), { sourceControl: () => repo })),
    'source-control',
  );
  expect(denied.problems[0]?.fix).toMatch(/app’s permissions.*Pull requests.*accept/);
});

test('at most twenty repos are tried, and the rest are said to have been skipped', async () => {
  const repos = Array.from({ length: 23 }, (_, i) => `insurer/repo-${i}`);
  const asked: string[] = [];
  const sourceControl = stubSourceControl({
    checkRepo: async (repo) => {
      asked.push(repo);
      return { repo, openPullRequests: 0, more: false };
    },
  });
  const report = await checkSetup(
    parts(config({ sourceControl: github(repos) }), { sourceControl: () => sourceControl }),
  );
  expect(asked).toEqual(repos.slice(0, 20));
  expect(section(report, 'source-control').lines.join('\n')).toMatch(/3 more .*not checked/);
  expect(section(report, 'source-control').status).toBe('ok');
});

test('an account GitHub will not name is a problem that says how to put it right', async () => {
  const sourceControl = stubSourceControl({ whoAmI: async () => null });
  const report = await checkSetup(parts(config(), { sourceControl: () => sourceControl }));
  const sc = section(report, 'source-control');
  expect(sc.status).toBe('problem');
  expect(sc.problems[0]?.fix).toContain('sourceControl.login');
});

test('a call that never answers is given up on, and the rest still reported', async () => {
  const stub: Tracker = { ...stubTracker(), listSlices: () => new Promise(() => undefined) };
  const sourceControl = stubSourceControl({ checkRepo: () => new Promise(() => undefined) });
  const report = await checkSetup(
    parts(config(), {
      tracker: () => ({ tracker: stub, trackerWriter: null }),
      sourceControl: () => sourceControl,
      sectionTimeoutMs: 20,
    }),
  );
  expect(section(report, 'tracker').problems[0]?.message).toMatch(/gave up|no answer/i);
  expect(section(report, 'source-control').status).toBe('problem');
  expect(section(report, 'identity').status).toBe('ok');
});

const agentDown = (code: AgentFailureCode, cause: string, detail?: AgentFailureDetail) =>
  new PortUnavailableError('agent', new AgentFailure(code, cause, detail));
const gatewayAgent = {
  kind: 'api',
  provider: 'openai-compatible',
  model: 'some-model',
  apiKeyEnv: 'MODEL_KEY',
  baseUrl: 'https://gateway.example/v1',
};
const commandAgent = { kind: 'command', command: ['my-agent', '--secret-flag', '{prompt}'] };
const apiAgent = { kind: 'api', provider: 'anthropic', model: 'some-model', apiKeyEnv: 'MODEL_KEY' };
/** A stand-in agent that counts its runs and keeps the prompts it was given. */
function standIn(answer: () => Promise<{ text: string }>) {
  const prompts: string[] = [];
  const agent = {
    run: async ({ prompt }: { prompt: string }) => {
      prompts.push(prompt);
      return answer();
    },
  };
  return { prompts, agent };
}

test('the agent is described and, unless asked, never run', async () => {
  const { prompts, agent } = standIn(async () => {
    throw new Error('must not run');
  });
  const report = await checkSetup(parts(config({ agent: commandAgent }), { agent: () => agent }));
  const section_ = section(report, 'agent');
  expect(section_.status).toBe('ok');
  expect(section_.lines.join('\n')).toMatch(/command/);
  // It says why it was not tried, and how to try it.
  expect(section_.lines.join('\n')).toMatch(/Not tested: run with --agent to send one small prompt/);
  expect(section_.lines.join('\n')).toMatch(/costs money and time/);
  // Arguments can hold anything, so only the program is named.
  expect(words(report)).not.toContain('--secret-flag');
  expect(prompts).toHaveLength(0);
});

test('a preset is named, with the program it runs', async () => {
  const given = config({ agent: { kind: 'command', preset: 'claude-code', model: 'some-model' } });
  const text = section(await checkSetup(parts(given)), 'agent').lines.join('\n');
  expect(text).toMatch(/claude-code preset/);
  expect(text).toMatch(/program "claude"/);
  expect(text).toMatch(/some-model/);
});

test('a model API is described by provider, model, address and the name of its key', async () => {
  const text = section(await checkSetup(parts(config({ agent: apiAgent }))), 'agent').lines.join('\n');
  expect(text).toMatch(/model API/);
  expect(text).toMatch(/anthropic/);
  expect(text).toMatch(/some-model/);
  expect(text).toMatch(/https:\/\/api\.anthropic\.com/);
  expect(text).toMatch(/MODEL_KEY/);
  expect(text).toMatch(/Not tested: run with --agent/);
});

test('with no agent configured, --agent has nothing to try and says so', async () => {
  const section_ = section(await checkSetup(parts(config(), { testAgent: true })), 'agent');
  expect(section_.status).toBe('not configured');
  expect(section_.lines.join('\n')).toMatch(/nothing for --agent to try/);
});

test('--agent sends one small prompt and says how long the answer took', async () => {
  const { prompts, agent } = standIn(async () => ({ text: '{"result":"Ready."}' }));
  const times = [1_000, 3_400];
  const report = await checkSetup(
    parts(config({ agent: commandAgent }), {
      agent: () => agent,
      testAgent: true,
      now: () => times.shift() ?? 0,
    }),
  );
  const section_ = section(report, 'agent');
  expect(prompts).toEqual(['Reply with the single word: ready']);
  expect(section_.status).toBe('ok');
  expect(section_.lines.join('\n')).toMatch(/It answered in 2\.4 seconds/);
  expect(section_.lines.join('\n')).not.toMatch(/Not tested/);
});

test('an answer without the word asked for is still an answer, and is not repeated', async () => {
  const { agent } = standIn(async () => ({ text: 'I cannot help with that PRIVATE' }));
  const report = await checkSetup(
    parts(config({ agent: commandAgent }), { agent: () => agent, testAgent: true }),
  );
  const section_ = section(report, 'agent');
  expect(section_.status).toBe('ok');
  expect(section_.lines.join('\n')).toMatch(/answered in .* but not with the word asked for/);
  expect(words(report)).not.toContain('PRIVATE');
});

const SIGN_IN = /sign in to it as the user Rangefinder runs as/;
test.each([
  [
    'program_not_found',
    'the agent command "claude" was not found',
    commandAgent,
    /not found/,
    /PATH|absolute path/,
  ],
  ['not_started', 'the agent could not be started: EACCES', commandAgent, /EACCES/, /executable/],
  ['timeout', 'the agent timed out after 180000 ms', commandAgent, /timed out/, /agent\.timeoutMs/],
  ['exit', 'the agent exited with code 2: unknown option', commandAgent, /code 2/, /by hand/],
  ['bad_answer', 'the agent wrote more output than the 5 byte limit', commandAgent, /more output/, /by hand/],
  ['http_401', 'the model API answered 401 (authentication_error)', apiAgent, /401/, /MODEL_KEY/],
  ['http_403', 'the model API answered 403 (permission_error)', apiAgent, /403/, /MODEL_KEY/],
  ['http_404', 'the model API answered 404 (not_found_error)', apiAgent, /404/, /agent\.model/],
  ['http_429', 'the model API answered 429 (rate_limit_error)', apiAgent, /429/, /wait|later/i],
  ['http_5xx', 'the model API answered 529 (overloaded_error)', apiAgent, /529/, /wait|later/i],
  [
    'timeout',
    'the model API did not answer within the time limit of 120000 ms',
    apiAgent,
    /time limit/,
    /agent\.timeoutMs/,
  ],
  ['unreachable', 'the model API could not be reached: ENOTFOUND', apiAgent, /ENOTFOUND/, /agent\.baseUrl/],
  [
    'redirect',
    'the model API could not be reached: the address answered with a redirect',
    apiAgent,
    /redirect/,
    /agent\.baseUrl/,
  ],
  ['http_4xx', 'the model API answered 400 (invalid_request_error)', apiAgent, /400/, /docs\/agents\.md/],
  [
    'cut_off',
    'the answer was cut off at maxOutputTokens (256)',
    apiAgent,
    /cut off/,
    /agent\.maxOutputTokens/,
  ],
  ['declined', 'the model declined to answer', apiAgent, /declined/, /filter|another model/],
  [
    'bad_answer',
    'the model API answered with something that is not JSON',
    apiAgent,
    /not JSON/,
    /agent\.baseUrl/,
  ],
] as const)(
  '--agent: %s ("%s") is a problem in words, with what to do',
  async (code, cause, agentConfig, message, fix) => {
    const { agent } = standIn(async () => {
      throw agentDown(code, cause);
    });
    const report = await checkSetup(
      parts(config({ agent: agentConfig }), { agent: () => agent, testAgent: true }),
    );
    const section_ = section(report, 'agent');
    expect(section_.status).toBe('problem');
    expect(report.ok).toBe(false);
    expect(section_.problems).toHaveLength(1);
    expect(section_.problems[0]?.message).toMatch(/did not answer/);
    expect(section_.problems[0]?.message).toMatch(message);
    expect(section_.problems[0]?.fix).toMatch(fix);
  },
);

/** The one problem of the agent section when a tried agent fails this way. */
async function agentProblem(agentConfig: unknown, error: unknown) {
  const { agent } = standIn(async () => {
    throw error;
  });
  const report = await checkSetup(
    parts(config({ agent: agentConfig }), { agent: () => agent, testAgent: true }),
  );
  const [problem] = section(report, 'agent').problems;
  if (!problem) throw new Error('expected a problem');
  return problem;
}

test('--agent: what a harness said of its own failure is shown as the harness’s words, with a general fix', async () => {
  const said = 'Credit balance is too low';
  const problem = await agentProblem(
    commandAgent,
    agentDown('reported', `the agent reported an error: ${said}`, { said }),
  );
  expect(problem.message).toBe('The agent did not answer: the harness said: Credit balance is too low.');
  expect(problem.fix).toMatch(/by hand/);
  expect(problem.fix).not.toMatch(SIGN_IN);
});

test.each([
  'Authentication error · This may be a temporary network issue, please try again',
  'Not logged in · Please run /login',
])('--agent: "%s" adds how to sign in to the general fix', async (said) => {
  const problem = await agentProblem(
    commandAgent,
    agentDown('reported', `the agent reported an error: ${said}`, { said }),
  );
  expect(problem.message).toBe(`The agent did not answer: the harness said: ${said}.`);
  expect(problem.fix).toMatch(/by hand/);
  expect(problem.fix).toMatch(SIGN_IN);
});

test('--agent: the fix is chosen by the code, never by words a harness or an API supplied', async () => {
  // Words that once chose "install the program", "check the model", "the key was refused" and "wait".
  for (const said of [
    'the agent command "x" was not found',
    'the model API answered 404 (model_not_found): model does not exist',
    '401 unauthorized: invalid api key',
    '429 rate limit: overloaded',
    'the request timed out',
    'the model API could not be reached',
    'the answer was cut off at maxOutputTokens',
  ]) {
    const reported = await agentProblem(
      commandAgent,
      agentDown('reported', `the agent reported an error: ${said}`, { said }),
    );
    expect(reported.fix, said).toMatch(/^The harness ran and reported a failure of its own\./);
    expect(reported.fix).not.toMatch(/Install the program|agent\.model|was refused|Wait a while|timeoutMs/);
    const exited = await agentProblem(
      commandAgent,
      agentDown('exit', `the agent exited with code 1: ${said}`),
    );
    expect(exited.fix, said).toMatch(/^Run the same command by hand/);
    const api = await agentProblem(
      apiAgent,
      agentDown('http_4xx', `the model API answered 400; the API said: ${said}`, { said }),
    );
    expect(api.fix, said).toMatch(/docs\/agents\.md/);
    expect(api.fix).not.toMatch(/agent\.model|MODEL_KEY|Wait a while|timeoutMs/);
  }
});

test('--agent: a failure with no code gets the general fix for its kind of agent', async () => {
  const plain = (cause: string) => new PortUnavailableError('agent', new Error(cause));
  expect((await agentProblem(commandAgent, plain('the agent command "x" was not found'))).fix).toMatch(
    /^Run the same command by hand/,
  );
  expect((await agentProblem(apiAgent, plain('the model API answered 401'))).fix).toMatch(/docs\/agents\.md/);
});

test('--agent: a refused parameter names the setting for the token limit, for the API that has it', async () => {
  const refused = () =>
    agentDown('http_4xx', 'the model API answered 400 (unsupported_parameter)', {
      kind: 'unsupported_parameter',
    });
  expect((await agentProblem(gatewayAgent, refused())).fix).toMatch(
    /agent\.tokenLimitField.*max_completion_tokens/,
  );
  const already = { ...gatewayAgent, tokenLimitField: 'max_completion_tokens' };
  expect((await agentProblem(already, refused())).fix).toMatch(/agent\.tokenLimitField.*max_tokens/);
  expect((await agentProblem(apiAgent, refused())).fix).not.toMatch(/tokenLimitField/);
  // The API's own name for a missing model chooses the model's fix: a token it picked from a short list, not its prose.
  const missing = agentDown('http_4xx', 'the model API answered 400 (model_not_found)', {
    kind: 'model_not_found',
  });
  expect((await agentProblem(gatewayAgent, missing)).fix).toMatch(/agent\.model/);
});

test('--agent: an old Claude Code that refuses the preset’s flags is pointed at its version', async () => {
  const preset = { kind: 'command', preset: 'claude-code' };
  const problem = await agentProblem(
    preset,
    agentDown('exit', "the agent exited with code 1: error: unknown option '--safe-mode'"),
  );
  expect(problem.fix).toMatch(/2\.1\.330/);
  expect(
    (await agentProblem(commandAgent, agentDown('exit', 'the agent exited with code 1'))).fix,
  ).not.toMatch(/2\.1\.330/);
});

test('the time allowed for --agent is the agent’s own limit and a little over, whichever kind it is', () => {
  expect(agentAllowanceMs(config({ agent: { ...apiAgent, timeoutMs: 120_000 } }).agent)).toBe(125_000);
  expect(agentAllowanceMs(config({ agent: { ...commandAgent, timeoutMs: 180_000 } }).agent)).toBe(185_000);
});

test('--agent: an agent that never answers is given up on, and the other sections still report', async () => {
  const { agent } = standIn(() => new Promise(() => {}));
  const report = await checkSetup(
    parts(config({ agent: commandAgent }), { agent: () => agent, testAgent: true, sectionTimeoutMs: 20 }),
  );
  expect(section(report, 'agent').problems[0]?.message).toMatch(/gave up/);
  expect(section(report, 'tracker').status).toBe('ok');
});

test('--agent: an unexpected failure shows none of its own words', async () => {
  const { agent } = standIn(async () => {
    throw new Error(`boom ${SECRET_TOKEN}`);
  });
  const report = await checkSetup(
    parts(config({ agent: commandAgent }), { agent: () => agent, testAgent: true }),
  );
  expect(section(report, 'agent').status).toBe('problem');
  expect(words(report)).not.toContain('boom');
});

test.each([false, true])(
  'a model API whose key is not set is a problem up front, and nothing is sent (--agent: %s)',
  async (testAgent) => {
    const unconfigured = new UnconfiguredAgent(
      'the environment variable MODEL_KEY (agent.apiKeyEnv) is not set',
    );
    let asked = 0;
    const run = unconfigured.run.bind(unconfigured);
    unconfigured.run = () => {
      asked += 1;
      return run();
    };
    const report = await checkSetup(
      parts(config({ agent: apiAgent }), { testAgent, agent: () => unconfigured }),
    );
    const section_ = section(report, 'agent');
    expect(section_.status).toBe('problem');
    expect(report.ok).toBe(false);
    expect(section_.problems).toEqual([
      {
        message: 'The agent cannot answer: the environment variable MODEL_KEY (agent.apiKeyEnv) is not set.',
        fix: expect.stringMatching(/Set it in the environment Rangefinder runs in.*rules only/),
      },
    ]);
    expect(section_.lines.join('\n')).not.toMatch(/Not tested/);
    expect(asked).toBe(0);
    // The other sections are untouched by it.
    expect(section(report, 'tracker').status).toBe('ok');
  },
);

test('from the command line: an unset model key stops neither the slices nor the rest of the check', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-check-nokey-'));
  const path = join(dir, 'config.json');
  writeFileSync(path, JSON.stringify({ ...loadConfig(DEMO), agent: apiAgent }));
  const slices = io({});
  expect(await run(['slices', '--config', path], slices.value)).toBe(0);
  expect(slices.err.join('\n')).toBe('');
  const checked = io({});
  expect(await run(['check', '--config', path], checked.value)).toBe(1);
  const all = checked.out.join('\n');
  expect(all).toMatch(/Agent: problem/);
  expect(all).toMatch(/the environment variable MODEL_KEY \(agent\.apiKeyEnv\) is not set\./);
  expect(all).not.toMatch(/is not set\. \(agent/);
  expect(all).toMatch(/Tracker: ok/);
  const spaced = io({ MODEL_KEY: 'sk-SECRET with spaces' });
  expect(await run(['check', '--config', path], spaced.value)).toBe(1);
  expect(spaced.out.join('\n')).toMatch(/MODEL_KEY \(agent\.apiKeyEnv\) does not hold an API key/);
  expect([...spaced.out, ...spaced.err].join('\n')).not.toContain('SECRET');
});

test('check --agent from the command line: the key never reaches the output', async () => {
  const key = 'sk-SECRET-model-key-123456';
  const base = loadConfig(DEMO);
  const dir = mkdtempSync(join(tmpdir(), 'rf-check-agent-'));
  const path = join(dir, 'config.json');
  // An address on this machine where nothing listens: the request is refused at once, and nothing leaves.
  const agent = {
    ...apiAgent,
    provider: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:9/v1',
    timeoutMs: 5000,
  };
  writeFileSync(path, JSON.stringify({ ...base, agent }));
  for (const flags of [[], ['--json']]) {
    const untested = io({ MODEL_KEY: key });
    expect(await run(['check', '--config', path, ...flags], untested.value)).toBe(0);
    expect(untested.out.join('\n')).toMatch(/Not tested: run with --agent/);
    const tested = io({ MODEL_KEY: key });
    expect(await run(['check', '--config', path, '--agent', ...flags], tested.value)).toBe(1);
    const all = [...tested.out, ...tested.err].join('\n');
    expect(all).toMatch(/did not answer/);
    expect(all).toMatch(/could not be reached/);
    expect(all).not.toContain(key);
  }
});

test('the usage names --agent', async () => {
  const t = io();
  await run(['--help'], t.value);
  expect(t.out.join('\n')).toMatch(/--agent\s+With "check"/);
});

test('the notifier is described and never used', async () => {
  let sent = 0;
  const notifier = {
    send: async () => {
      sent += 1;
    },
  };
  const given = config({ notifier: { kind: 'webhook', urlEnv: 'HOOK_URL', format: 'slack' } });
  const report = await checkSetup(parts(given, { notifier: () => notifier as never }));
  const section_ = section(report, 'notifier');
  expect(section_.status).toBe('ok');
  expect(section_.lines.join('\n')).toMatch(/webhook/);
  expect(section_.lines.join('\n')).toContain('HOOK_URL');
  expect(section_.lines.join('\n')).toContain('not tested: checking would post a message');
  expect(sent).toBe(0);
});

test('a notifier whose address is missing is a problem that names the variable', async () => {
  const given = config({ notifier: { kind: 'teams', urlEnv: 'HOOK_URL' } });
  const report = await checkSetup(
    parts(given, {
      notifier: () => {
        throw new ConfigError(
          'The environment variable HOOK_URL (named by urlEnv) is not set. (notifier.urlEnv)',
        );
      },
    }),
  );
  expect(section(report, 'notifier').status).toBe('problem');
  expect(section(report, 'notifier').problems[0]?.message).toContain('HOOK_URL');
});

test('identity is described by kind, without the person’s email', async () => {
  const report = await checkSetup(parts(config()));
  expect(section(report, 'identity').lines.join('\n')).toMatch(/local/);
  expect(words(report)).not.toContain('ada@insurer.example');
});

test('the words end by saying whether anything needs attention', async () => {
  expect(formatCheck(await checkSetup(parts(config()))).at(-1)).toMatch(/Nothing checked needs attention/);
  const tracker = new InMemoryTracker(sampleData());
  tracker.failNextCall();
  const bad = await checkSetup(parts(config(), { tracker: () => ({ tracker, trackerWriter: null }) }));
  expect(formatCheck(bad).at(-1)).toMatch(/1 section needs attention: Tracker/);
  expect(formatCheck(bad).join('\n')).toMatch(/Tracker: problem/);
  expect(formatCheck(bad).join('\n')).toMatch(/To fix: /);
});

// --- through the command line ---

test('rangefinder check on the demo exits 0 with a section per integration', async () => {
  const t = io();
  expect(await run(['check'], t.value)).toBe(0);
  const text = t.out.join('\n');
  for (const title of ['Config', 'Tracker', 'Source control', 'Agent', 'Notifier', 'Identity']) {
    expect(text).toMatch(new RegExp(`^${title}: (ok|not configured)$`, 'm'));
  }
  expect(text).toContain(DEMO);
});

test('rangefinder check --json prints the same as one object', async () => {
  const t = io();
  expect(await run(['check', '--json'], t.value)).toBe(0);
  const body = JSON.parse(t.out.join('\n')) as CheckReport;
  expect(body.ok).toBe(true);
  expect(body.sections.map((s) => s.name)).toContain('source-control');
});

test('check takes no arguments and is in the help', async () => {
  const t = io();
  expect(await run(['check', 'extra'], t.value)).toBe(2);
  const help = io();
  await run(['--help'], help.value);
  expect(help.out.join('\n')).toMatch(/^ {2}check\s+/m);
});

function realConfig(extra: Record<string, unknown> = {}): string {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-check-')), 'c.json');
  writeFileSync(
    path,
    JSON.stringify({
      modules: { plan: false, review: true, boardSummary: true },
      tracker: jira,
      sourceControl: github(['insurer/claims-service']),
      notifier: { kind: 'webhook', urlEnv: 'HOOK_URL' },
      identity: { kind: 'local', user: { id: 'u', name: 'Ada', email: 'ada@insurer.example' } },
      ...extra,
    }),
  );
  return path;
}

test('with no secrets set, each integration says which variable is missing, and the exit code is 1', async () => {
  const t = io({});
  expect(await run(['check', '--config', realConfig(), '--json'], t.value)).toBe(1);
  const body = JSON.parse(t.out.join('\n')) as CheckReport;
  expect(section(body, 'tracker').problems[0]?.message).toMatch(/JIRA_EMAIL|JIRA_TOKEN/);
  expect(section(body, 'source-control').problems[0]?.message).toContain('GH_TOKEN');
  expect(section(body, 'notifier').problems[0]?.message).toContain('HOOK_URL');
  expect(section(body, 'config').status).toBe('ok');
});

test('a config that cannot be loaded is the one problem reported, exit code 1', async () => {
  const t = io({});
  expect(await run(['check', '--config', 'missing-file.json'], t.value)).toBe(1);
  expect(t.out.join('\n')).toMatch(/^Config: problem$/m);
  expect(t.out.join('\n')).toContain('missing-file.json');
  const j = io({});
  expect(await run(['check', '--config', 'missing-file.json', '--json'], j.value)).toBe(1);
  expect((JSON.parse(j.out.join('\n')) as CheckReport).ok).toBe(false);
});

test('no secret is ever printed: not the token, the email or the webhook address', async () => {
  // Nothing listens at these addresses in a test, so every call fails; what matters is what is printed.
  const env = {
    JIRA_EMAIL: SECRET_EMAIL,
    JIRA_TOKEN: SECRET_TOKEN,
    GH_TOKEN: SECRET_TOKEN,
    HOOK_URL: SECRET_HOOK,
  };
  const original = globalThis.fetch;
  // A careless library puts the request in its error; the output must still hold no secret.
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    throw new Error(`failed with ${JSON.stringify(init?.headers)} ${SECRET_EMAIL} ${SECRET_HOOK}`);
  }) as typeof fetch;
  try {
    for (const flags of [[], ['--json']]) {
      const t = io(env);
      expect(await run(['check', '--config', realConfig(), ...flags], t.value)).toBe(1);
      const everything = [...t.out, ...t.err].join('\n');
      expect(everything).not.toContain(SECRET_TOKEN);
      expect(everything).not.toContain(SECRET_EMAIL);
      expect(everything).not.toContain('secretpath');
      expect(everything).not.toContain(Buffer.from(`${SECRET_EMAIL}:${SECRET_TOKEN}`).toString('base64'));
      expect(everything).toContain('could not be reached');
    }
  } finally {
    globalThis.fetch = original;
  }
});

test('unmapped statuses are grouped from what the problem carries, whatever its words', async () => {
  const tracker: Tracker = {
    ...stubTracker(),
    listSlices: async () => ({
      slices: [],
      problems: [
        { code: 'unmapped_status', message: 'worded some other way', status: 'Bin', count: 26, of: 'slice' },
        { code: 'unmapped_status', message: 'and another', status: 'Preparing', count: 19, of: 'slice' },
      ],
    }),
  };
  const report = await checkSetup(parts(config(), { tracker: () => ({ tracker, trackerWriter: null }) }));
  const section_ = section(report, 'tracker');
  expect(section_.problems).toHaveLength(1);
  expect(section_.problems[0]?.message).toMatch(
    /45 slices are hidden because 2 Jira statuses.*Bin \(26\), Preparing \(19\)/,
  );
});

/** The sample tracker, saying of its rank what it is told to and listing slices with the ranks given. */
function rankedTracker(source: RankSource | undefined, rank: (key: string) => string | null): Tracker {
  const real = new InMemoryTracker(sampleData());
  const tracker: Tracker = {
    listSlices: async (query) => {
      const list = await real.listSlices(query);
      return { ...list, slices: list.slices.map((slice) => ({ ...slice, rank: rank(slice.key) })) };
    },
    getSlice: (key) => real.getSlice(key),
    getFeature: (key) => real.getFeature(key),
    listTasks: (key) => real.listTasks(key),
    listTasksFor: (keys) => real.listTasksFor(keys),
    getNote: (key, marker) => real.getNote(key, marker),
  };
  if (source !== undefined) tracker.rankSource = async () => source;
  return tracker;
}
const rankLines = async (tracker: Tracker) => {
  const report = await checkSetup(parts(config(), { tracker: () => ({ tracker, trackerWriter: null }) }));
  const found = section(report, 'tracker');
  return { found, lines: found.lines.filter((line) => line.startsWith('Rank: ')) };
};

test('the tracker section says where rank is read from', async () => {
  const sample = await checkSetup(parts(config()));
  expect(section(sample, 'tracker').lines).toContain('Rank: read from the sample data.');
  const jiraLike = await rankLines(rankedTracker({ from: 'customfield_10019' }, () => '0|a:'));
  expect(jiraLike.lines).toEqual(['Rank: read from customfield_10019.']);
  expect(jiraLike.found.status).toBe('ok');
});

test('with no rank it says why and names the setting, and that is not a failure', async () => {
  const why =
    'Jira lists 2 rank fields (customfield_1, customfield_2) and does not say which one the boards use';
  const { found, lines } = await rankLines(rankedTracker({ from: null, why }, () => null));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain(`Rank: not available: ${why}.`);
  expect(lines[0]).toContain('The Upstream board is in key order');
  expect(lines[0]).toMatch(/set tracker\.rankField to the id of that field/);
  expect(found.status).toBe('ok');
  expect(found.problems).toEqual([]);
});

test('a rank field that holds a rank on no slice read is said too', async () => {
  const { lines } = await rankLines(rankedTracker({ from: 'customfield_404' }, () => null));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(
    /^Rank: not available: none of the \d+ slices read holds a rank in customfield_404\./,
  );
  expect(lines[0]).toContain('tracker.rankField');
});

test('where no setting would bring the rank back, none is named', async () => {
  const why = 'Jira is rebalancing its ranks, so the board is in key order for now';
  const { found, lines } = await rankLines(rankedTracker({ from: null, why, settable: false }, () => null));
  expect(lines).toEqual([
    `Rank: not available: ${why}. No setting changes this: run the check again later, and see docs/jira.md, "Rank".`,
  ]);
  expect(found.status).toBe('ok');
});

test('the line the tracker adds to its list about rank is not reported as a problem as well', async () => {
  const tracker = rankedTracker({ from: null, why: 'Jira lists no rank field on this site' }, () => null);
  const listSlices = tracker.listSlices.bind(tracker);
  tracker.listSlices = async (query) => {
    const list = await listSlices(query);
    const said = { code: 'rank_unavailable' as const, message: "The tracker's rank is not available." };
    return { ...list, problems: [...list.problems, said] };
  };
  const { found, lines } = await rankLines(tracker);
  expect(lines).toHaveLength(1);
  expect(found.problems).toEqual([]);
  expect(found.status).toBe('ok');
});

test('a tracker that does not say where its rank comes from is taken at its slices', async () => {
  expect((await rankLines(rankedTracker(undefined, () => '0|a:'))).lines).toEqual([
    'Rank: read from the tracker.',
  ]);
  const none = await rankLines(rankedTracker(undefined, () => null));
  expect(none.lines).toEqual([
    'Rank: not available: the tracker gave none. The Upstream board is in key order.',
  ]);
});

test('text from the tracker in the reason for no rank is kept to one line', async () => {
  const { lines } = await rankLines(
    rankedTracker({ from: null, why: 'line one\nline two\u001b[31m' }, () => null),
  );
  expect(lines[0]).not.toMatch(/[\n\u001b]/);
});

const BOARD_UNREAD = 'The sprints of board 12 (tracker.scope.sprints.board) could not be read: ';
const sprintScoped = (
  tracker: Partial<Tracker>,
  scope: Record<string, unknown> = { sprints: { board: 12 } },
) =>
  parts(config({ tracker: { ...jira, scope } }), {
    tracker: () => ({ tracker: { ...stubTracker(), ...tracker }, trackerWriter: null }),
  });

test('a tracker scoped to sprints says which board and which sprints, as plain lines', async () => {
  const notes = [
    'Scope by sprints: board 12, "Claims board" (tracker.scope.sprints).',
    'Sprints in scope: "Sprint 41" (closed), "Sprint 42" (active), "Sprint 43" (future, from board 31).',
  ];
  const report = await checkSetup(sprintScoped({ scopeNotes: async () => notes }));
  const tracker = section(report, 'tracker');
  expect(tracker.status).toBe('ok');
  expect(tracker.lines).toEqual(expect.arrayContaining(notes));
  expect(words(report)).toContain(
    '  ✓ Sprints in scope: "Sprint 41" (closed), "Sprint 42" (active), "Sprint 43" (future, from board 31).',
  );
});

test('what the tracker says of its scope is bounded and kept to one line each', async () => {
  const report = await checkSetup(
    sprintScoped({
      scopeNotes: async () => [
        `first\u001b[31m\nsecond ${'x'.repeat(5000)}`,
        ...Array.from({ length: 50 }, (_, n) => `line ${n}`),
      ],
    }),
  );
  const lines = section(report, 'tracker').lines;
  const first = lines.find((line) => line.startsWith('first'));
  expect(first).toMatch(/^first \[31m second x+$/);
  expect((first ?? '').length).toBeLessThanOrEqual(2000);
  expect(lines.filter((line) => /^line \d+$/.test(line))).toHaveLength(9);
});

test('a tracker with nothing to say of its scope adds nothing, and one that fails at it is a problem', async () => {
  const quiet = section(await checkSetup(sprintScoped({ scopeNotes: async () => [] })), 'tracker');
  expect(quiet.lines.join('\n')).not.toMatch(/sprint/i);
  const failing = section(
    await checkSetup(
      sprintScoped({
        scopeNotes: async () => {
          throw down('tracker', `${BOARD_UNREAD}Jira answered 500`);
        },
      }),
    ),
    'tracker',
  );
  expect(failing.status).toBe('problem');
  expect(failing.problems[0]?.message).toBe(
    `Reading the sprints in scope failed: ${BOARD_UNREAD}Jira answered 500.`,
  );
});

test.each([
  [
    "Jira answered 404, so no board with that id was found. The id is the number in the board's address in Jira, after /boards/",
    /Set tracker\.scope\.sprints\.board to the number in the board's address/,
  ],
  [
    'Jira answered 403, so the account is not allowed to see that board',
    /account behind JIRA_TOKEN.*see the board/,
  ],
  [
    'Jira answered 400, which it does for a board that has no sprints (a Kanban board)',
    /board that has sprints/,
  ],
  ['Jira could not be reached: the request timed out', /Try again.*tracker\.timeoutMs/],
  ['Jira could not be reached: ECONNREFUSED', /tracker\.baseUrl/],
  ['Jira answered with something too large to read', /Run the check again/],
])(
  'a board that cannot be read ("%s") names the setting and never sends anyone to baseUrl by mistake',
  async (why, fix) => {
    const report = await checkSetup(
      sprintScoped({
        listSlices: async () => {
          throw down('tracker', `${BOARD_UNREAD}${why}`);
        },
      }),
    );
    const tracker = section(report, 'tracker');
    expect(tracker.problems).toHaveLength(1);
    expect(tracker.problems[0]?.message).toBe(`Listing the slices failed: ${BOARD_UNREAD}${why}.`);
    expect(tracker.problems[0]?.fix).toMatch(fix);
    // Nothing is listed in place of what could not be scoped, and the fix says so.
    expect(tracker.problems[0]?.fix).toMatch(/Nothing is listed until the sprints can be read/);
    if (/404/.test(why)) expect(tracker.problems[0]?.fix).not.toContain('tracker.baseUrl');
  },
);

test('a board answering 401 is still the credentials', async () => {
  const report = await checkSetup(
    sprintScoped({
      listSlices: async () => {
        throw down('tracker', `${BOARD_UNREAD}Jira answered 401`);
      },
    }),
  );
  expect(section(report, 'tracker').problems[0]?.fix).toMatch(/JIRA_EMAIL.*JIRA_TOKEN/);
});

test('a problem with the sprints in scope has a fix that names the settings', async () => {
  const message =
    'No slices are listed: board 12 (tracker.scope.sprints.board) has no active, future or recent closed sprint, and only work in those sprints is in scope.';
  const report = await checkSetup(
    sprintScoped({ listSlices: async () => ({ slices: [], problems: [{ code: 'sprint_scope', message }] }) }),
  );
  const tracker = section(report, 'tracker');
  expect(tracker.status).toBe('problem');
  expect(tracker.problems[0]?.message).toBe(message);
  expect(tracker.problems[0]?.fix).toMatch(/tracker\.scope\.sprints\.closed/);
  expect(tracker.problems[0]?.fix).toMatch(/tracker\.scope\.sprints\.orJql/);
  expect(tracker.problems[0]?.fix).toContain('docs/jira.md, "Scope by sprints"');
});

test('a rejected query points at orJql when that is the clause the operator wrote', async () => {
  const cause = 'The clause in tracker.scope.sprints.orJql is the likely cause: Jira answered 400: no';
  const report = await checkSetup(
    sprintScoped(
      {
        listSlices: async () => {
          throw down('tracker', cause);
        },
      },
      { sprints: { board: 12, orJql: 'status changed after -30d' } },
    ),
  );
  expect(section(report, 'tracker').problems[0]?.fix).toMatch(
    /^Check the clause in tracker\.scope\.sprints\.orJql first/,
  );
});

test('the line naming the sprints, as long as the tracker ever makes it, keeps its count of the rest', async () => {
  // The Jira adapter bounds the line to 1,600 characters so that this cut never takes its end.
  const names = Array.from({ length: 13 }, (_, n) => `"Sprint ${n} ${'w'.repeat(90)}…" (future)`).join(', ');
  const line = `Sprints in scope: ${names} and 31 more.`;
  expect(line.length).toBeGreaterThan(1_400);
  expect(line.length).toBeLessThanOrEqual(1_600);
  const report = await checkSetup(sprintScoped({ scopeNotes: async () => [line] }));
  expect(section(report, 'tracker').lines).toContain(line);
  expect(words(report)).toMatch(/ and 31 more\.$/m);
});

test('a query refused for its sprints has a fix about the sprints, not the project or the issue types', async () => {
  const sprints = 'a sprint named from tracker.scope.sprints that Jira no longer has';
  const failing = (cause: string, scope?: Record<string, unknown>) =>
    checkSetup(
      sprintScoped(
        {
          listSlices: async () => {
            throw down('tracker', cause);
          },
        },
        scope,
      ),
    );
  const alone = section(
    await failing(`The likely cause is ${sprints}: Jira answered 400: Sprint with id '43' does not exist.`),
    'tracker',
  ).problems[0];
  expect(alone?.message).toMatch(
    /^Listing the slices failed: the tracker rejected the query \(The likely cause is a sprint/,
  );
  expect(alone?.fix).toMatch(/^Run the check again: a sprint deleted a moment ago is read afresh\./);
  expect(alone?.fix).toContain('tracker.scope.sprints.board');
  expect(alone?.fix).not.toMatch(/projectKey|issueTypes|owningTeamField|orJql|scope\.jql/);
  const both = section(
    await failing(
      `The likely cause is the clause in tracker.scope.jql or tracker.scope.sprints.orJql, or ${sprints}: Jira answered 400: no`,
      { jql: 'a = 1', sprints: { board: 12, orJql: 'status changed after -30d' } },
    ),
    'tracker',
  ).problems[0];
  expect(both?.fix).toContain('check the clause in tracker.scope.jql and tracker.scope.sprints.orJql');
  expect(both?.fix).not.toMatch(/projectKey|issueTypes/);
});

test('more sprints than are read has a fix of its own, which does not offer what cannot cure it', async () => {
  const message =
    'Only the first 1000 active and future sprints of board 12 were read: Jira has more, and work that is only in the rest is not shown.';
  const report = await checkSetup(
    sprintScoped({
      listSlices: async () => ({ slices: [], problems: [{ code: 'sprint_scope_cut', message }] }),
    }),
  );
  const problem = section(report, 'tracker').problems[0];
  expect(problem?.message).toBe(message);
  expect(problem?.fix).toMatch(/no setting raises that/);
  expect(problem?.fix).toMatch(/does not help/);
  expect(problem?.fix).toContain('tracker.scope.sprints.orJql');
  expect(problem?.fix).not.toMatch(/start or plan a sprint|raise tracker\.scope\.sprints\.closed/);
});

test('for Jira, the tracker section says which stages no status is mapped to', async () => {
  const some = section(await checkSetup(reporting([])), 'tracker');
  const line = some.lines.find((l) => l.startsWith('Stages with no Jira status mapped'));
  // The test config maps only "In Dev" to in-build.
  expect(line).toBe(
    'Stages with no Jira status mapped: backlog, in-testing, released. Nothing can be shown at those stages. docs/jira-setup.md says what each stage expects.',
  );
  expect(some.status).toBe('ok');
});

test('for Jira with every stage mapped, it says so; a stage reached only by a blocked status counts', async () => {
  const statusMap = {
    Backlog: 'backlog',
    'To Do': 'ready',
    'Code Review': 'in-review',
    Handover: 'handover',
    'In QA': 'in-testing',
    Proved: 'proved',
    Deployed: 'deployed',
    Done: 'released',
  };
  const report = await checkSetup(
    parts(config({ tracker: { ...jira, statusMap, blockedStatuses: ['Blocked'] } }), {
      tracker: () => ({ tracker: stubTracker(), trackerWriter: null }),
    }),
  );
  const lines = section(report, 'tracker').lines;
  // in-build has no status of its own here, but blocked tickets are shown there by default.
  expect(lines).toContain('Every stage the boards need has a Jira status mapped to it.');
  expect(lines.join('\n')).not.toContain('Stages with no Jira status mapped');
  // The upstream stages are optional, and are said on a line of their own.
  expect(lines).toContain(
    "Optional stages with no status or label: proposed, selected, sliced, committed, closed. Nothing is shown at those stages; the Upstream board's Proposed and Committed columns still hold backlog and ready slices: docs/jira-setup.md.",
  );
});

test('the optional stages are never listed among the stages with no status, and a label counts as reaching one', async () => {
  const linesFor = async (tracker: Record<string, unknown>) =>
    section(
      await checkSetup(
        parts(config({ tracker: { ...jira, ...tracker } }), {
          tracker: () => ({ tracker: stubTracker(), trackerWriter: null }),
        }),
      ),
      'tracker',
    ).lines;
  const every = {
    Backlog: 'backlog',
    'To Do': 'ready',
    'In Dev': 'in-build',
    'Code Review': 'in-review',
    Handover: 'handover',
    'In QA': 'in-testing',
    Proved: 'proved',
    Deployed: 'deployed',
    Done: 'released',
  };
  const some = await linesFor({
    statusMap: { ...every, Committed: 'committed' },
    stageLabels: { proposed: 'rf-proposed' },
  });
  expect(some).toContain(
    "Optional stages with no status or label: selected, sliced, closed. Nothing is shown at those stages; the Upstream board's Proposed and Committed columns still hold backlog and ready slices: docs/jira-setup.md.",
  );
  const all = await linesFor({
    statusMap: { ...every, Committed: 'committed', Closed: 'closed' },
    stageLabels: { proposed: 'rf-proposed', 'being-sliced': 'rf-shaping', sliced: 'rf-sliced' },
  });
  expect(all).toContain('Every stage has a Jira status or a label mapped to it.');
  expect(all.join('\n')).not.toContain('Optional stages');
  const statuses = await linesFor({
    statusMap: {
      ...every,
      P: 'proposed',
      S: 'being-sliced',
      Sl: 'sliced',
      Committed: 'committed',
      Closed: 'closed',
    },
  });
  expect(statuses).toContain('Every stage has a Jira status mapped to it.');
  // A stage that is missing and is not optional is still said as before, with the optional ones apart.
  const few = await linesFor({ stageLabels: { closed: 'rf-closed' } });
  expect(few).toContain(
    'Stages with no Jira status mapped: backlog, in-testing, released. Nothing can be shown at those stages. docs/jira-setup.md says what each stage expects.',
  );
  // No status maps to released there, so the closed label can never apply: closed is not reached.
  expect(few).toContain(
    "Optional stages with no status or label: proposed, selected, sliced, committed, closed. Nothing is shown at those stages; the Upstream board's Proposed and Committed columns still hold backlog and ready slices: docs/jira-setup.md.",
  );
  // A label for an early stage reaches nothing either when no status puts a ticket before ready.
  const { Backlog: _none, ...noBacklog } = every;
  const stranded = await linesFor({ statusMap: noBacklog, stageLabels: { committed: 'rf-committed' } });
  expect(stranded.join('\n')).toMatch(
    /Optional stages with no status or label: proposed, selected, sliced, committed, closed\./,
  );
  // A workflow that says "proposed" needs no plain backlog as well.
  const book = await linesFor({ statusMap: { ...noBacklog, Proposed: 'proposed' } });
  expect(book.join('\n')).not.toContain('Stages with no Jira status mapped');
  expect(book).toContain('Every stage the boards need has a Jira status mapped to it.');
});

test('a Jira with nothing that says sliced is told that a sliced slice reads as selected; one that has it is not', async () => {
  const linesFor = async (tracker: Record<string, unknown>) =>
    section(
      await checkSetup(
        parts(config({ tracker: { ...jira, ...tracker } }), {
          tracker: () => ({ tracker: stubTracker(), trackerWriter: null }),
        }),
      ),
      'tracker',
    ).lines;
  const SAID =
    "Sliced has no status or label here, so a slice that is sliced reads as Selected, and the Upstream board's Sliced column stays empty (a feature that has been sliced has no card, and its slices would have been in it): docs/jira-setup.md.";
  const base = { Backlog: 'backlog', 'To Do': 'ready', 'In Dev': 'in-build', Sel: 'being-shaped' };
  expect(await linesFor({ statusMap: base })).toContain(SAID);
  // Written the other ways, and said by a label, it is there: nothing to say.
  expect(await linesFor({ statusMap: { ...base, Sl: 'sliced' } })).not.toContain(SAID);
  expect(await linesFor({ statusMap: base, stageLabels: { sliced: 'rf-sliced' } })).not.toContain(SAID);
  expect(await linesFor({ statusMap: { ...base, Sel: 'selected' } })).toContain(SAID);
});

test('a Jira with no status for deployed is told that a deployed slice reads as Claimed; one that has it is not', async () => {
  const linesFor = async (tracker: Record<string, unknown>) =>
    section(
      await checkSetup(
        parts(config({ tracker: { ...jira, ...tracker } }), {
          tracker: () => ({ tracker: stubTracker(), trackerWriter: null }),
        }),
      ),
      'tracker',
    ).lines;
  const SAID =
    'Deployed has no Jira status here, so a slice whose every part is in production but not yet switched on reads as Proved, and the Upstream board draws it in Claimed, not in Deployed: docs/jira-setup.md.';
  const base = { Backlog: 'backlog', 'To Do': 'ready', 'In Dev': 'in-build', Proved: 'proved' };
  const lines = await linesFor({ statusMap: base });
  expect(lines).toContain(SAID);
  // It is said on its own line and not as a stage nothing is mapped to.
  expect(lines.join('\n')).not.toMatch(/Stages with no Jira status mapped:[^.]*deployed/);
  expect(await linesFor({ statusMap: { ...base, Deployed: 'deployed' } })).not.toContain(SAID);
});

test('a Jira with nothing that says specifying, planning or proved is told what reads in its place, and what it costs; one that has them is not', async () => {
  const linesFor = async (tracker: Record<string, unknown>) =>
    section(
      await checkSetup(
        parts(config({ tracker: { ...jira, ...tracker } }), {
          tracker: () => ({ tracker: stubTracker(), trackerWriter: null }),
        }),
      ),
      'tracker',
    ).lines.join('\n');
  const base = { Backlog: 'backlog', 'In Dev': 'in-build', 'In QA': 'in-testing', Done: 'released' };
  const bare = await linesFor({ statusMap: base });
  expect(bare).toContain(
    'Specifying has no Jira status here, so a slice that is being specified reads as the stage before it that has a status or a label, and the Specifying column of the Team board stays empty: docs/jira-setup.md.',
  );
  expect(bare).toContain(
    'Planning has no Jira status here (nor Ready, which reads as Planning), so a slice that is being planned reads as the stage before it that has a status, the Planning column of the Team board and its limit stay empty, and the cycle time starts when work in build starts instead: docs/jira-setup.md.',
  );
  expect(bare).toContain(
    'Proved has no Jira status here (nor Ready for Release, which reads as Proved), so a slice that has passed its testing reads as In testing until it is deployed or released, and the throughput and the cycle time, which end at Proved, cannot be counted: docs/jira-setup.md.',
  );
  // Each is there when a status says it, under the new id or the old one.
  const said = await linesFor({
    statusMap: { ...base, Spec: 'specifying', Plan: 'ready', Shipped: 'ready-for-release' },
  });
  expect(said).not.toMatch(/Specifying has no Jira status here/);
  expect(said).not.toMatch(/Planning has no Jira status here/);
  expect(said).not.toMatch(/Proved has no Jira status here/);
});

test('the sample tracker says nothing of Jira statuses', async () => {
  const lines = section(await checkSetup(parts(config({ tracker: { kind: 'memory' } }))), 'tracker').lines;
  expect(lines.join('\n')).not.toMatch(/Jira status mapped/);
});

// --- defects ---

const withDefects = (extra: Record<string, unknown> = {}) =>
  config({ tracker: { ...jira, owningTeamField: 'customfield_10001', defects: {} }, ...extra });

test('a Jira tracker with no tracker.defects says defects are not read, names the setting, and asks for none', async () => {
  let asked = 0;
  const real = new InMemoryTracker(sampleData());
  const report = await checkSetup(
    parts(config(), {
      tracker: () => ({
        tracker: {
          ...stubTracker(),
          listSlices: (query) => real.listSlices(query),
          listDefects: async () => {
            asked += 1;
            return { defects: [], problems: [] };
          },
        },
        trackerWriter: null,
      }),
    }),
  );
  expect(section(report, 'tracker').lines).toContain(
    'Defects are not read: set tracker.defects to show them in rows of their own on the Team board. docs/jira.md, "Defects", says how.',
  );
  expect(section(report, 'tracker').status).toBe('ok');
  expect(asked).toBe(0);
});

test('with tracker.defects, the check says how many defects were read and how many are urgent', async () => {
  const report = await checkSetup(parts(withDefects()));
  expect(section(report, 'tracker').lines).toContain(
    'Read 5 defects that are not released: 2 urgent. 1 is past proved, on the Release board.',
  );
  expect(section(report, 'tracker').status).toBe('ok');
  const sample = await checkSetup(parts(loadConfig(DEMO)));
  expect(section(sample, 'tracker').lines).toContain(
    'Read 5 defects that are not released: 2 urgent. 1 is past proved, on the Release board.',
  );
});

test('defects are read for the default team, which is shown its own and those no team owns', async () => {
  const report = await checkSetup(parts(withDefects({ defaultTeam: 'sales' })));
  expect(section(report, 'tracker').lines).toContain(
    'Read 3 defects that are not released, for the default team "sales" (its own and those with no team): none urgent.',
  );
});

test('a tracker that has no defects to give says so', async () => {
  const report = await checkSetup(
    parts(withDefects(), { tracker: () => ({ tracker: stubTracker(), trackerWriter: null }) }),
  );
  expect(section(report, 'tracker').lines).toContain('Defects are not read: this tracker lists none.');
});

test('unmapped defect statuses are reported with the others, as one problem, and counted as defects', async () => {
  const real = new InMemoryTracker(sampleData());
  const report = await checkSetup(
    parts(withDefects(), {
      tracker: () => ({
        tracker: {
          ...stubTracker(),
          listSlices: async () => ({ slices: [], problems: [hidden(4, 'Bin')] }),
          listDefects: async (query) => ({
            defects: (await real.listDefects(query)).defects,
            problems: [
              { ...hidden(2, 'Triage'), of: 'defect' as const },
              { ...hidden(1, 'Bin'), of: 'defect' as const },
              {
                code: 'too_many_defects' as const,
                message: 'Only the 200 most recently updated defects are shown.',
              },
            ],
          }),
        },
        trackerWriter: null,
      }),
    }),
  );
  const tracker = section(report, 'tracker');
  expect(tracker.problems).toHaveLength(2);
  expect(tracker.problems[0]?.message).toBe(
    '4 slices and 3 defects are hidden because 2 Jira statuses are not mapped to a stage: Bin (4, and 1 defect), Triage (2 defects).',
  );
  expect(tracker.problems[0]?.fix).toContain('  Triage: <stage>');
  expect(tracker.unmappedStatuses).toEqual([
    { name: 'Bin', slices: 4, tasks: 0, defects: 1 },
    { name: 'Triage', slices: 0, tasks: 0, defects: 2 },
  ]);
  expect(tracker.problems[1]).toEqual({
    message: 'Only the 200 most recently updated defects are shown.',
    fix: expect.stringMatching(/200 are listed.*tracker\.ignoreStatuses/),
  });
});

test('defects that cannot be read are a problem that names the setting, and the rest of the tracker check still runs', async () => {
  const report = await checkSetup(
    parts(withDefects(), {
      tracker: () => ({
        tracker: {
          ...stubTracker(),
          listDefects: async () => {
            throw down(
              'tracker',
              "The issue type in tracker.defects.issueType, if the site has no type of that name, is the likely cause: Jira answered 400: The value 'Bug' does not exist for the field 'issuetype'.",
            );
          },
        },
        trackerWriter: null,
      }),
    }),
  );
  const tracker = section(report, 'tracker');
  expect(tracker.status).toBe('problem');
  expect(tracker.problems).toHaveLength(1);
  expect(tracker.problems[0]?.message).toMatch(/^Listing the defects failed: .*tracker\.defects\.issueType/);
  expect(tracker.problems[0]?.fix).toMatch(/tracker\.defects\.issueType.*Bug/);
  expect(tracker.lines.some((line) => line.startsWith('Rank:'))).toBe(true);
  expect(tracker.lines.some((line) => /^Read \d+ slices? in flight/.test(line))).toBe(true);
});

test('the defect counts are on the tracker section as fields, for --json, and not only in a sentence', async () => {
  const report = await checkSetup(parts(withDefects()));
  expect(section(report, 'tracker').defects).toEqual({
    onBoard: 4,
    // Of every defect read: the one in release testing is urgent too.
    urgent: 2,
    listed: 4,
    pastBoard: 1,
    onReleaseBoard: 2,
    releaseListed: 2,
  });
  const forTeam = await checkSetup(parts(withDefects({ defaultTeam: 'sales' })));
  expect(section(forTeam, 'tracker').defects).toEqual({
    onBoard: 3,
    urgent: 0,
    listed: 3,
    pastBoard: 0,
    onReleaseBoard: 1,
    releaseListed: 1,
  });
  // They survive the second lock on secrets, which rebuilds each section.
  expect(section(withoutSecrets(report, ['a-secret']), 'tracker').defects).toEqual(
    section(report, 'tracker').defects,
  );
  expect(JSON.parse(JSON.stringify(report)).sections[1].defects.urgent).toBe(2);
  // A tracker that reads none has no such field: absent is not the same as zero.
  expect(section(await checkSetup(parts(config())), 'tracker').defects).toBeUndefined();
});

test('the counts are of every defect, listed or not, and say how many are past the board', async () => {
  const real = new InMemoryTracker(sampleData());
  const report = await checkSetup(
    parts(withDefects(), {
      tracker: () => ({
        tracker: {
          ...stubTracker(),
          listDefects: async (query) => ({
            defects: (await real.listDefects(query)).defects,
            problems: [],
            tally: {
              byStage: [
                { stage: 'ready' as const, count: 150, urgent: 4, noTeam: 0 },
                { stage: 'in-build' as const, count: 55, urgent: 1, noTeam: 0 },
                { stage: 'proved' as const, count: 3, urgent: 0, noTeam: 0 },
              ],
              pastBoard: 2,
              pastBoardUrgent: 1,
            },
          }),
        },
        trackerWriter: null,
      }),
    }),
  );
  const tracker = section(report, 'tracker');
  // Urgent is of every defect read, the one past the board among them; "listed" is said of each board.
  expect(tracker.defects).toEqual({
    onBoard: 208,
    urgent: 6,
    listed: 4,
    pastBoard: 2,
    onReleaseBoard: 5,
    releaseListed: 2,
  });
  expect(tracker.lines).toContain(
    'Read 210 defects that are not released: 6 urgent. 4 of the 208 on the Team board are listed. 2 are past proved, on the Release board. 2 of the 5 on the Release board are listed.',
  );
});

test('each way a list of defects is cut has a fix of its own', async () => {
  const fixFor = async (cut: 'listed' | 'release-listed' | 'scanned' | 'partial') => {
    const report = await checkSetup(
      parts(withDefects(), {
        tracker: () => ({
          tracker: {
            ...stubTracker(),
            listDefects: async () => ({
              defects: [],
              problems: [{ code: 'too_many_defects' as const, cut, message: `Cut: ${cut}.` }],
            }),
          },
          trackerWriter: null,
        }),
      }),
    );
    return section(report, 'tracker').problems.find((p) => p.message === `Cut: ${cut}.`)?.fix ?? '';
  };
  expect(await fixFor('listed')).toMatch(/200 are listed.*every one is still counted/);
  // The scan limit is not the cap: nothing past it is counted, and no status setting is the cure.
  expect(await fixFor('scanned')).toMatch(/2,000.*neither shown nor counted/);
  expect(await fixFor('scanned')).not.toMatch(/200 are listed/);
  expect(await fixFor('partial')).toMatch(/tracker\.timeoutMs/);
  // The Release board's cut is not the Team board's: nothing there is counted against a limit.
  expect(await fixFor('release-listed')).toMatch(/Release board.*200.*each of its two columns/);
  expect(await fixFor('release-listed')).not.toMatch(/counted against the limits/);
  expect(await fixFor('listed')).toMatch(/Team board/);
});

test('a defect type that is a sub-task type is a problem with a fix that names the setting', async () => {
  const report = await checkSetup(
    parts(withDefects(), {
      tracker: () => ({
        tracker: {
          ...stubTracker(),
          listDefects: async () => ({
            defects: [],
            problems: [
              {
                code: 'defects_unavailable' as const,
                count: 2,
                message: 'No defects are shown: the issue type "Bug" is a sub-task type on this Jira site.',
              },
            ],
          }),
        },
        trackerWriter: null,
      }),
    }),
  );
  const tracker = section(report, 'tracker');
  expect(tracker.status).toBe('problem');
  expect(tracker.problems[0]?.fix).toMatch(/tracker\.defects\.issueType/);
});

// --- drafting a plan: described in the agent section, and nothing is run for it ---

const draftDir = () => mkdtempSync(join(tmpdir(), 'rf-check-draft-'));

test('with the plan module on and no plan.draft, the agent section says drafting is off', async () => {
  const text = section(await checkSetup(parts(config())), 'agent').lines.join('\n');
  expect(text).toMatch(/Drafting a plan from a slice’s page is off: plan.draft is not set/);
  const off = config({ modules: { plan: false, review: true, boardSummary: true } });
  expect(section(await checkSetup(parts(off)), 'agent').lines.join('\n')).not.toMatch(/Drafting/);
});

test('drafting says which checkouts are found and which are missing, by repo name, and that the agent can explore, without running it', async () => {
  const here = draftDir();
  const { prompts, agent } = standIn(async () => {
    throw new Error('must not run');
  });
  let explored = 0;
  const explorer = {
    ...agent,
    explore: async () => {
      explored += 1;
      return { text: '' };
    },
  };
  mkdirSync(join(here, '.git'));
  const given = config({
    agent: { kind: 'command', preset: 'claude-code' },
    plan: { draft: { checkouts: { 'insurer/api': here, 'insurer/ios': '/no/such/checkout' } } },
  });
  for (const testAgent of [false, true]) {
    const run = { ...agent, run: async () => ({ text: 'ready' }), explore: explorer.explore };
    const section_ = section(await checkSetup(parts(given, { agent: () => run, testAgent })), 'agent');
    const text = section_.lines.join('\n');
    expect(text).toContain(`Drafting: insurer/api is checked out at ${here}.`);
    // One of two is missing: a warning, since slices that name the other repo can still be drafted.
    expect(section_.status).toBe('ok');
    expect(section_.problems).toEqual([]);
    expect(text).toContain(
      'Warning: Drafting: the checkout for insurer/ios is missing. /no/such/checkout is not a directory on this machine.',
    );
    expect(text).toMatch(/plan\.draft\.checkouts/);
  }
  expect(explored).toBe(0);
  expect(prompts).toHaveLength(0);
});

test('where a checkout is found and its standing guidance names no accessibility level, the check says so and how to fix it; a named level, or no checkout, says nothing', async () => {
  const none = draftDir();
  const named = draftDir();
  for (const dir of [none, named]) {
    mkdirSync(join(dir, '.git'));
    mkdirSync(join(dir, '.rangefinder'));
  }
  writeFileSync(
    join(none, '.rangefinder', 'rules.md'),
    'Use the simplest approach. We care about accessibility.',
  );
  writeFileSync(join(named, '.rangefinder', 'rules.md'), 'Every screen meets WCAG 2.2 AA.');
  const { agent } = standIn(async () => ({ text: 'ready' }));
  const run = { ...agent, explore: async () => ({ text: '' }) };
  const lines = async (checkouts: Record<string, string>) =>
    section(
      await checkSetup(
        parts(config({ agent: { kind: 'command', preset: 'claude-code' }, plan: { draft: { checkouts } } }), {
          agent: () => run,
        }),
      ),
      'agent',
    ).lines.join('\n');
  const said = await lines({ 'insurer/api': none });
  expect(said).toContain('names no accessibility level');
  expect(said).toContain('WCAG 2.2 AA');
  expect(said).toMatch(/to fix/i);
  // One repo that names a level is enough: the standing guidance, taken together, names one.
  expect(await lines({ 'insurer/api': none, 'insurer/ios': named })).not.toContain(
    'names no accessibility level',
  );
  expect(await lines({ 'insurer/ios': named })).not.toContain('names no accessibility level');
  // No checkout there: no guidance to read, and nothing said about it.
  expect(await lines({ 'insurer/api': '/no/such/checkout' })).not.toContain('names no accessibility level');
});

test('drafting with an agent that cannot explore, or none, is a problem that says what can', async () => {
  const draft = { draft: { checkouts: { 'insurer/api': draftDir() } } };
  const { agent } = standIn(async () => ({ text: 'ready' }));
  const cannot = section(
    await checkSetup(parts(config({ agent: commandAgent, plan: draft }), { agent: () => agent })),
    'agent',
  );
  expect(cannot.status).toBe('problem');
  expect(cannot.problems[0]?.message).toBe(
    'Drafting: plan.draft is set, but the configured agent has no read-only way to read repos.',
  );
  expect(cannot.problems[0]?.fix).toMatch(/claude-code preset.*exploreCommand/);
  const none = section(await checkSetup(parts(config({ plan: draft }))), 'agent');
  expect(none.problems[0]?.message).toMatch(/no agent is configured to draft with/);
});

/** The agent section of a check with drafting configured, the agent a stand-in that is never run. */
async function draftingSection(given: ReturnType<typeof config>) {
  const { agent } = standIn(async () => ({ text: 'ready' }));
  const explorer = { ...agent, explore: async () => ({ text: '' }) };
  return section(await checkSetup(parts(given, { agent: () => explorer })), 'agent');
}
const repoDir = () => {
  const dir = draftDir();
  mkdirSync(join(dir, '.git'));
  return dir;
};

test('a missing checkout is a problem only when every checkout is missing', async () => {
  const all = await draftingSection(
    config({
      agent: { kind: 'command', preset: 'claude-code' },
      plan: { draft: { checkouts: { 'insurer/api': '/no/such/a', 'insurer/ios': '/no/such/b' } } },
    }),
  );
  expect(all.status).toBe('problem');
  expect(all.problems.map((p) => p.message)).toEqual([
    'Drafting: none of the configured checkouts is there. insurer/api: /no/such/a is not a directory on this machine. insurer/ios: /no/such/b is not a directory on this machine.',
  ]);
  expect(all.problems[0]?.fix).toMatch(/plan\.draft\.checkouts/);
});

test('a checkout with no .git is warned about, and one that is the root or the home directory is a problem', async () => {
  const bare = draftDir();
  const warned = await draftingSection(
    config({
      agent: { kind: 'command', preset: 'claude-code' },
      plan: { draft: { checkouts: { 'insurer/api': bare, 'insurer/ios': repoDir() } } },
    }),
  );
  expect(warned.status).toBe('ok');
  const text = warned.lines.join('\n');
  expect(text).toContain(`Warning: Drafting: ${bare} (insurer/api) has no .git`);
  expect(text.match(/has no \.git/g)).toHaveLength(1);

  for (const path of ['/', homedir()]) {
    const wide = await draftingSection(
      config({
        agent: { kind: 'command', preset: 'claude-code' },
        plan: { draft: { checkouts: { 'insurer/api': path, 'insurer/ios': repoDir() } } },
      }),
    );
    expect(wide.status).toBe('problem');
    expect(wide.problems[0]?.message).toMatch(
      /Drafting: the checkout for insurer\/api is (the whole filesystem|your home directory), not a repo/,
    );
  }
});

test('"read-only" is said only of the preset; a command written out is vouched for by whoever wrote the config', async () => {
  const draft = { draft: { checkouts: { 'insurer/api': repoDir() } } };
  const preset = (
    await draftingSection(config({ agent: { kind: 'command', preset: 'claude-code' }, plan: draft }))
  ).lines.join('\n');
  expect(preset).toMatch(/the claude-code preset gives the agent three read-only tools/);
  expect(preset).toMatch(/not proven/);
  expect(preset).toMatch(/Prove it before you trust it/);
  expect(preset).toMatch(/It was not run for this/);

  const written = (
    await draftingSection(
      config({
        agent: { kind: 'command', command: ['my-agent'], exploreCommand: ['my-agent', '{dirs}'] },
        plan: draft,
      }),
    )
  ).lines.join('\n');
  expect(written).not.toMatch(/read-only/);
  expect(written).toMatch(/whoever wrote the config vouches that it only reads/);
  expect(written).toMatch(/It was not run for this/);
});

test('a time limit a browser may not wait for is said plainly, and so is a config that serve would refuse', async () => {
  const dir = repoDir();
  const long = await draftingSection(
    config({
      agent: { kind: 'command', preset: 'claude-code' },
      plan: { draft: { checkouts: { 'insurer/api': dir }, timeoutSeconds: 900 } },
    }),
  );
  expect(long.lines.join('\n')).toMatch(
    /Note: plan\.draft\.timeoutSeconds is 900.*browser may give up.*about five minutes.*rangefinder plan draft/s,
  );
  const short = await draftingSection(
    config({
      agent: { kind: 'command', preset: 'claude-code' },
      plan: { draft: { checkouts: { 'insurer/api': dir } } },
    }),
  );
  expect(short.lines.join('\n')).not.toMatch(/browser may give up/);

  const demo = await draftingSection(
    config({
      demo: true,
      tracker: { kind: 'memory' },
      agent: { kind: 'command', preset: 'claude-code' },
      plan: { draft: { checkouts: { 'insurer/api': dir } } },
    }),
  );
  expect(demo.status).toBe('problem');
  expect(demo.problems[0]?.message).toMatch(/rangefinder serve will not start.*demo is on/is);
});

const automationLines = (report: CheckReport): string[] =>
  section(report, 'tracker').lines.filter((line) =>
    /automation|Close tickets on release|Flag a defect with no team|Record when resolved/.test(line),
  );

test('the three Jira automations of the book: said to be there or missing only where the tracker could tell', async () => {
  const stub: Tracker = {
    ...stubTracker(),
    listSlices: (query) => new InMemoryTracker(sampleData()).listSlices(query),
    automations: async () => ({
      'close-on-release': { state: 'present' },
      'flag-defect-without-team': { state: 'missing' },
      'record-resolved': { state: 'unreadable', reason: 'the token may not read automation rules' },
    }),
  };
  const report = await checkSetup(
    parts(config(), { tracker: () => ({ tracker: stub, trackerWriter: null }) }),
  );
  const lines = automationLines(report);
  expect(lines[0]).toBe(
    'The three Jira automations the book asks for (Rangefinder performs none of them; it only looks):',
  );
  expect(lines[1]).toBe('Close tickets on release: appears to be there.');
  expect(lines[2]).toMatch(/^Flag a defect with no team: appears to be missing\. /);
  expect(lines[3]).toMatch(
    /^Record when resolved: could not be read \(the token may not read automation rules\)\. To look by hand: /,
  );
  // Rangefinder does not perform them, and their absence is no fault of the setup it checks.
  expect(
    section(report, 'tracker')
      .problems.map((p) => p.message)
      .join('\n'),
  ).not.toMatch(/automation/i);
});

test('a tracker that cannot say reads as "could not be read" for all three, never as there or missing', async () => {
  const cannot = await checkSetup(parts(config()));
  const failing: Tracker = {
    ...stubTracker(),
    listSlices: (query) => new InMemoryTracker(sampleData()).listSlices(query),
    automations: async () => {
      throw new PortUnavailableError('tracker', new Error(`Jira answered 403 ${SECRET_TOKEN}`));
    },
  };
  const failed = await checkSetup(
    parts(config(), { tracker: () => ({ tracker: failing, trackerWriter: null }) }),
  );
  for (const report of [cannot, failed]) {
    const lines = automationLines(report).slice(1);
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(line).toMatch(/: could not be read \(.+\)\. To look by hand: /);
      expect(line).not.toMatch(/appears to be/);
    }
  }
  expect(automationLines(cannot)[1]).toContain('the sample data has no automation rules to read');
  expect(words(failed)).not.toContain(SECRET_TOKEN);
});

test('the adoption section is advice only: each thing not yet in place says what to change, and it is never a problem', async () => {
  const report = await checkSetup(parts(config()));
  const adoption = section(report, 'adoption');
  expect(adoption.status).toBe('ok');
  expect(adoption.problems).toEqual([]);
  expect(report.ok).toBe(true);
  const text = adoption.lines.join('\n');
  // The sample has no status categories to read, no dark label configured and limits the book suggested.
  expect(text).toMatch(/Not yet: No tracker status is mapped to Proved/);
  expect(text).toMatch(/Not yet: No dark marker is configured/);
  expect(text).toMatch(/To fix: Switch the release module on/);
  expect(text).toMatch(/Not yet: No limit of the team's own is set for .*In review/);
  expect(text).toMatch(
    /In place: Source control is configured with an adapter that can read the main line build\./,
  );
});

test("the adoption section reads Jira's done category through the tracker, and says it is in place when it is", async () => {
  const base = new InMemoryTracker(sampleData());
  const tracker = Object.assign(Object.create(base) as Tracker, {
    statusCategories: async () => new Map([['Verified', 'done']]),
  });
  const given = config({
    tracker: { ...jira, statusMap: { Verified: 'proved' } },
    release: { darkLabel: 'dark' },
    modules: { plan: true, review: true, boardSummary: true, release: true },
    board: { limits: { ready: 2, 'in-build': 3, 'in-review': 3, handover: 2, 'in-testing': 2 } },
  });
  const adoption = section(
    await checkSetup(parts(given, { tracker: () => ({ tracker, trackerWriter: null }) })),
    'adoption',
  );
  const text = adoption.lines.join('\n');
  expect(text).toContain(
    'In place: The last team stage (Proved) maps to Verified, which Jira puts in its done category.',
  );
  expect(text).toContain('In place: Every team column has a limit.');
  expect(text).toContain('In place: Work that is merged and not yet on is marked with the label dark.');
});

test('the adoption section says it could not tell, and carries on, when the tracker cannot be read', async () => {
  const adoption = section(
    await checkSetup(
      parts(config(), {
        tracker: () => {
          throw new Error('JIRA_TOKEN is not set');
        },
      }),
    ),
    'adoption',
  );
  expect(adoption.status).toBe('ok');
  expect(adoption.lines.join('\n')).toMatch(/Not known: The share of tickets/);
});

test('the adoption section gives the share of slices with no owning team from the one listing the tracker section made', async () => {
  const memory = new InMemoryTracker(sampleData(), { now: () => Date.parse('2026-11-23T00:00:00.000Z') });
  let asks = 0;
  const stripped: Tracker = {
    listSlices: async (query) => {
      asks += 1;
      const found = await memory.listSlices(query);
      return { ...found, slices: found.slices.map((s, i) => (i < 2 ? { ...s, owningTeam: null } : s)) };
    },
    getSlice: (key) => memory.getSlice(key),
    getFeature: (key) => memory.getFeature(key),
    listTasks: (key) => memory.listTasks(key),
    listTasksFor: (keys) => memory.listTasksFor(keys),
    getNote: (key, marker) => memory.getNote(key, marker),
  };
  const adoption = section(
    await checkSetup(parts(config(), { tracker: () => ({ tracker: stripped, trackerWriter: null }) })),
    'adoption',
  );
  expect(asks).toBe(1);
  expect(adoption.lines.join('\n')).toMatch(/Not yet: 3 of 23 slices read \(13%\) have no owning-team value/);
  expect(adoption.lines.join('\n')).toMatch(/To fix: Set the owning-team field/);
});

const azureBoards = (extra: Record<string, unknown> = {}) => ({
  kind: 'azure-boards',
  baseUrl: 'https://dev.azure.com/example-org',
  project: 'Claims',
  tokenEnv: 'AZ_TOKEN',
  ...extra,
});

test('Azure Boards is named in the Setup check, with the project, the address and the variable that holds the token', async () => {
  const report = await checkSetup(parts(config({ tracker: azureBoards() })));
  const text = section(report, 'tracker').lines.join('\n');
  expect(text).toContain(
    'The tracker is Azure Boards, project Claims, at https://dev.azure.com/example-org.',
  );
  expect(text).toContain('The token is read from AZ_TOKEN.');
  expect(text).toContain('Writes are off (tracker.writes.enabled)');
  expect(text).not.toContain('projectKey');
});

test.each([
  ['Azure DevOps answered 401', /refused the personal access token/, /AZ_TOKEN/],
  ['Azure DevOps answered 403', /would not allow this/, /Work Items \(Read\)/],
  ['Azure DevOps answered 404', /nothing answers/, /tracker\.project/],
  ['Azure DevOps answered 400', /rejected the query/, /tracker\.types/],
])(
  'an Azure Boards outage (%s) is explained in Azure words, naming the variable and never the token',
  async (cause, message, fix) => {
    const failing = {
      ...new InMemoryTracker(sampleData()),
      listSlices: async () => {
        throw down('tracker', cause);
      },
    } as unknown as InMemoryTracker;
    const report = await checkSetup(
      parts(config({ tracker: azureBoards() }), {
        tracker: () => ({ tracker: failing, trackerWriter: null }),
      }),
    );
    const problem = section(report, 'tracker').problems[0];
    expect(problem?.message).toMatch(message);
    expect(problem?.fix).toMatch(fix);
    expect(JSON.stringify(problem)).not.toMatch(/Jira/);
  },
);

const jiraServer = (extra: Record<string, unknown> = {}) => ({
  kind: 'jira-server',
  baseUrl: 'https://jira.example.com/jira',
  projectKey: 'CLAIM',
  tokenEnv: 'JS_TOKEN',
  ...extra,
});

test('Jira Server is named in the Setup check, with the project, the address and the variable that holds the token', async () => {
  const report = await checkSetup(parts(config({ tracker: jiraServer() })));
  const text = section(report, 'tracker').lines.join('\n');
  expect(text).toContain(
    'The tracker is Jira Server or Data Center, project CLAIM, at https://jira.example.com/jira.',
  );
  expect(text).toContain('The token is read from JS_TOKEN.');
  expect(text).toContain('tracker.epicLinkField is not set');
  expect(text).toContain('Writes are off (tracker.writes.enabled)');
});

test.each([
  ['Jira answered 401', /refused the personal access token/, /JS_TOKEN/],
  ['Jira answered 403', /would not allow this/, /may browse the project/],
  ['Jira answered 404', /nothing answers/, /context path/],
  ['Jira answered 400', /rejected the query/, /tracker\.issueTypes/],
])(
  'a Jira Server outage (%s) is explained in its words, naming the variable and never the token',
  async (cause, message, fix) => {
    const failing = {
      ...new InMemoryTracker(sampleData()),
      listSlices: async () => {
        throw down('tracker', cause);
      },
    } as unknown as InMemoryTracker;
    const report = await checkSetup(
      parts(config({ tracker: jiraServer() }), {
        tracker: () => ({ tracker: failing, trackerWriter: null }),
      }),
    );
    const problem = section(report, 'tracker').problems[0];
    expect(problem?.message).toMatch(message);
    expect(problem?.fix).toMatch(fix);
    expect(JSON.stringify(problem)).not.toMatch(/email/i);
  },
);

describe('the issue type mapping', () => {
  const withTypes = (
    read: () => Promise<Array<{ name: string; subtask: boolean | null; level: number | null }> | null>,
  ) => ({
    ...stubTracker(),
    projectIssueTypes: read,
  });
  const partsWith = (given: RangefinderConfig, tracker: object) =>
    parts(given, { tracker: () => ({ tracker: tracker as Tracker, trackerWriter: null }) });
  const book = (extra: Record<string, unknown> = {}) =>
    config({ tracker: { ...jira, mapping: 'slice-epic', ...extra } });

  test('a config that names no mapping says it reads as feature-epic, and that a new setup follows the book', async () => {
    const report = await checkSetup(parts(config()));
    const lines = section(report, 'tracker').lines;
    expect(lines).toContain(
      'Issue type mapping: feature-epic, because tracker.mapping is not set (Epic = feature, Story = slice, Sub-task = task). A new setup follows the book (slice-epic): name tracker.mapping to say which this project uses.',
    );
    expect(lines).toContain('Read as: feature "Epic", slice "Story", task "Sub-task".');
    expect(section(report, 'tracker').status).toBe('ok');
  });

  test('a config that names slice-epic says so, and what each type is read as', async () => {
    const lines = section(await checkSetup(parts(book())), 'tracker').lines;
    expect(lines.some((l) => l.startsWith('Issue type mapping: slice-epic (tracker.mapping)'))).toBe(true);
    expect(lines).toContain('Read as: feature "Initiative", slice "Epic", task "Task".');
  });

  test('a project whose types fit the mapping says so', async () => {
    const tracker = withTypes(async () => [
      { name: 'Initiative', subtask: false, level: 2 },
      { name: 'Epic', subtask: false, level: 1 },
      { name: 'Task', subtask: false, level: 0 },
    ]);
    const report = await checkSetup(partsWith(book(), tracker));
    expect(section(report, 'tracker').lines).toContain(
      'The issue types the mapping reads exist in the project and fit it.',
    );
    expect(section(report, 'tracker').status).toBe('ok');
  });

  test('a mismatch is a problem that names the setting to change', async () => {
    const tracker = withTypes(async () => [
      { name: 'Epic', subtask: false, level: 1 },
      { name: 'Task', subtask: false, level: 0 },
    ]);
    const report = await checkSetup(partsWith(book(), tracker));
    const found = section(report, 'tracker');
    expect(found.status).toBe('problem');
    expect(found.problems[0]?.message).toMatch(/no issue type "Initiative".*tracker\.mapping is slice-epic/);
    expect(found.problems[0]?.fix).toMatch(/tracker\.issueTypes\.feature/);
  });

  test('a config that names nothing is checked against what it reads as, and the problem says it is not named', async () => {
    const tracker = withTypes(async () => [
      { name: 'Epic', subtask: false, level: 1 },
      { name: 'Story', subtask: false, level: 0 },
      { name: 'Task', subtask: false, level: 0 },
    ]);
    const report = await checkSetup(
      partsWith(config({ tracker: { ...jira, issueTypes: { task: 'Task' } } }), tracker),
    );
    const found = section(report, 'tracker');
    expect(found.problems[0]?.message).toMatch(/tracker\.mapping is not set, so it reads as feature-epic/);
    expect(found.problems[0]?.fix).toMatch(/slice-epic/);
  });

  test('when Jira does not say, or cannot be asked, that is a line and not a problem', async () => {
    const silent = await checkSetup(
      partsWith(
        book(),
        withTypes(async () => null),
      ),
    );
    expect(section(silent, 'tracker').lines).toContain(
      'Jira did not say which issue types the project has, so the mapping was not checked against them.',
    );
    expect(section(silent, 'tracker').status).toBe('ok');
    const failing = await checkSetup(
      partsWith(
        book(),
        withTypes(async () => {
          throw down('tracker', 'the request timed out');
        }),
      ),
    );
    expect(
      section(failing, 'tracker').lines.some((l) =>
        l.startsWith("The project's issue types could not be read"),
      ),
    ).toBe(true);
    expect(section(failing, 'tracker').status).toBe('ok');
  });
});
