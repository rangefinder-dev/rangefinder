import {
  type Defect,
  type FlowMeasures,
  flowMeasures,
  forecast,
  historySince,
  type ReleaseDecision,
  ReportSchema,
  reportMarkdown,
  type Slice,
  type SpecDecision,
  type SpecQuestion,
  type Stage,
  type StageHistory,
} from '@rangefinder-dev/core';
import { describe, expect, it } from 'vitest';
import { buildReport, type ReportInput } from './build.js';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-11-25T09:00:00.000Z');
const period = { since: new Date('2026-11-16T00:00:00.000Z'), until: now };
const ago = (days: number): string => new Date(now.getTime() - days * DAY).toISOString();

const slice = (key: string, stage: Stage, more: Partial<Slice> = {}): Slice => ({
  key,
  title: `Title of ${key}`,
  featureKey: key.split('-')[0] ?? null,
  stage,
  intent: `Someone can do ${key}. More about it follows here.`,
  intentBlocks: [],
  examples: [],
  owningTeam: 'claims',
  updatedAt: ago(1),
  blockers: [],
  url: `https://jira.example/browse/${key}`,
  rank: null,
  grouped: null,
  ...more,
});
const history = (
  key: string,
  steps: Array<[Stage, number]>,
  kind: 'slice' | 'defect' = 'slice',
): StageHistory => ({
  key,
  kind,
  owningTeam: 'claims',
  transitions: steps.map(([stage, days]) => ({ stage, at: ago(days) })),
});
const question = (id: string, more: Partial<SpecQuestion> = {}): SpecQuestion => ({
  id,
  question: `Question ${id}?`,
  whoKnows: 'Dana Whitlock, the claims manager',
  changesBuild: true,
  state: 'open',
  decisionId: null,
  by: 'Asha Rao',
  at: ago(3),
  drafted: null,
  ...more,
});
const decision = (id: string, days: number, more: Partial<SpecDecision> = {}): SpecDecision => ({
  id,
  what: `Decision ${id}`,
  why: 'Because the old export is enough',
  by: 'Asha Rao',
  at: ago(days),
  drafted: null,
  ...more,
});
const releaseDecision = (days: number, more: Partial<ReleaseDecision> = {}): ReleaseDecision => ({
  release: '2026.12',
  versionId: '10012',
  decision: 'release',
  reason: 'Everything in it is proved',
  by: 'Morgan Lee',
  email: 'morgan@example.com',
  at: ago(days),
  packHash: 'a'.repeat(64),
  tickets: [],
  ...more,
});

const histories: StageHistory[] = [
  history('QUOTE-6', [
    ['committed', 30],
    ['in-build', 20],
    ['released', 3],
  ]),
  history('QUOTE-1', [
    ['committed', 60],
    ['released', 20],
  ]),
  history('CLAIM-1', [
    ['committed', 40],
    ['in-build', 12],
  ]),
  history('CLAIM-4', [
    ['committed', 40],
    ['in-testing', 2],
  ]),
];

function input(more: Partial<ReportInput> = {}): ReportInput {
  const flow: FlowMeasures = flowMeasures({
    history: histories,
    since: historySince(now, 12),
    now,
    limits: { ready: 6, 'in-build': 4, 'in-review': null, handover: null, 'in-testing': 3 },
    countBy: 'slice',
  });
  return {
    now,
    period,
    team: 'claims',
    slices: [
      slice('QUOTE-6', 'released'),
      slice('QUOTE-1', 'released'),
      slice('CLAIM-1', 'in-build'),
      slice('CLAIM-4', 'in-testing'),
      slice('CLAIM-2', 'ready'),
      slice('CLAIM-20', 'committed'),
    ],
    featureTitles: new Map([
      ['QUOTE', 'Get a quote and buy'],
      ['CLAIM', 'Make a claim'],
    ]),
    defects: [],
    history: histories,
    flow,
    forecast: {
      made: forecast({ weekly: [1, 2, 1, 0, 2, 1, 2, 1], count: 3, from: now }),
      queue: ['CLAIM-4', 'CLAIM-1', 'CLAIM-2'],
    },
    columns: [
      { stage: 'ready', count: 1, limit: 6, state: 'under' },
      { stage: 'in-build', count: 5, limit: 4, state: 'over', defects: 1 },
      { stage: 'in-review', count: 0, limit: null, state: 'under' },
      { stage: 'handover', count: 0, limit: null, state: 'under' },
      { stage: 'in-testing', count: 3, limit: 3, state: 'at' },
    ],
    countBy: 'task',
    blocked: [],
    defectsRead: true,
    // The label helper of the code base is handed in: the report has no stage names of its own.
    stageLabel: (stage) => `«${stage}»`,
    specify: null,
    release: null,
    missing: [],
    ...more,
  };
}
const texts = (lines: Array<{ says: string; quoted: string[] }>): string[] =>
  lines.map((one) => [one.says, ...one.quoted].join(' | '));

describe('part 1, delivered', () => {
  it('lists the slices released in the period under their feature, each with one line of its intent', () => {
    const report = buildReport(input());
    expect(report.delivered.groups).toHaveLength(1);
    expect(report.delivered.groups[0]?.feature).toBe('Get a quote and buy');
    const [line] = report.delivered.groups[0]?.lines ?? [];
    expect(line).toMatchObject({
      rule: 'delivered',
      ref: { kind: 'slice', key: 'QUOTE-6', title: 'Title of QUOTE-6' },
      says: `Released on ${ago(3).slice(0, 10)}.`,
      quoted: ['Someone can do QUOTE-6.'],
    });
    // Released before the period: not this report's.
    expect(JSON.stringify(report.delivered)).not.toContain('QUOTE-1');
    expect(report.delivered.notSwitchedOn).toBeNull();
    expect(() => ReportSchema.parse(report)).not.toThrow();
  });

  it('with the release module on, counts as delivered only what is recorded as on for users', () => {
    const more = [
      history('QUOTE-7', [
        ['in-build', 20],
        ['released', 2],
      ]),
      history('QUOTE-8', [
        ['in-build', 20],
        ['released', 2],
      ]),
      history('QUOTE-9', [
        ['in-build', 20],
        ['released', 2],
      ]),
    ];
    const report = buildReport(
      input({
        history: [...histories, ...more],
        slices: [
          ...input().slices,
          slice('QUOTE-7', 'released'),
          slice('QUOTE-8', 'released'),
          slice('QUOTE-9', 'released'),
        ],
        release: {
          flagLevel: 'gradual',
          rungs: new Map([
            ['QUOTE-6', 'everyone'],
            ['QUOTE-7', 'testers'],
            ['QUOTE-8', null],
            ['QUOTE-9', 'unreadable'],
          ]),
          decisions: new Map(),
          due: [],
          notes: [],
        },
      }),
    );
    expect(report.delivered.groups.flatMap((group) => group.lines.map((one) => one.ref?.key))).toEqual([
      'QUOTE-6',
    ]);
    expect(report.delivered.groups[0]?.lines[0]?.says).toMatch(/its flag is recorded as on for everyone\.$/);
    expect(report.delivered.notSwitchedOn?.map((one) => [one.ref?.key, one.says.split('; ')[1]])).toEqual([
      ['QUOTE-7', 'its flag is recorded as on for testers.'],
      ['QUOTE-8', 'nothing is recorded of its flag.'],
      ['QUOTE-9', 'the record of its flag could not be read.'],
    ]);
  });

  it('where slices are released behind no flag, a release is a delivery', () => {
    const report = buildReport(
      input({ release: { flagLevel: 'none', rungs: new Map(), decisions: new Map(), due: [], notes: [] } }),
    );
    expect(report.delivered.groups[0]?.lines[0]?.says).toBe(`Released on ${ago(3).slice(0, 10)}.`);
    expect(report.delivered.notSwitchedOn).toEqual([]);
  });

  it('says so, and lists nothing, when the history could not be read', () => {
    const report = buildReport(
      input({ history: null, flow: null, forecast: null, missing: ['The history could not be read.'] }),
    );
    expect(report.delivered.groups).toEqual([]);
    expect(report.delivered.notes).toEqual([
      'Which slices were released in the period is not known: the history of the tracker could not be read.',
    ]);
    expect(report.forecast.why).toMatch(/^n\/a: /);
    expect(report.forecast.lines).toEqual([]);
    expect(report.trends).toEqual([]);
    expect(report.missing).toEqual(['The history could not be read.']);
    // Never a nought standing in for what is not known.
    expect(reportMarkdown(report)).not.toMatch(/\b0 slices released/);
  });

  it('counts a slice released in the period that the tracker no longer lists, by its key', () => {
    const report = buildReport(input({ slices: input().slices.filter((one) => one.key !== 'QUOTE-6') }));
    expect(report.delivered.groups).toEqual([]);
    expect(report.delivered.notes.join(' ')).toMatch(
      /1 slice released in the period is not in the list the tracker gave: QUOTE-6/,
    );
  });
});

describe('part 2, in progress', () => {
  it('holds each column against its limit, in what the limit counts, and says what is over', () => {
    const report = buildReport(input());
    expect(texts(report.inProgress.lines.filter((one) => one.rule === 'column'))).toEqual([
      'Ready: 1 of 6 tasks.',
      'In build: 5 of 4 tasks and defects, over the limit.',
      'In review: none, and no limit.',
      'Handover: none, and no limit.',
      'In testing: 3 of 3 tasks, at the limit.',
    ]);
  });

  it('lists the slices being worked on, nearest to done first, with how long each has been in its stage', () => {
    const report = buildReport(input());
    const worked = report.inProgress.lines.filter((one) => one.rule === 'in-flight');
    expect(worked.map((one) => [one.ref?.key, one.says])).toEqual([
      ['CLAIM-4', '«in-testing» for 2 days.'],
      ['CLAIM-1', '«in-build» for 12 days.'],
    ]);
  });

  const finished = (key: string, days: number, kind: 'slice' | 'defect'): StageHistory =>
    history(
      key,
      [
        ['in-build', days + 3],
        ['ready-for-release', days],
      ],
      kind,
    );
  const unplanned = (report: ReturnType<typeof buildReport>) =>
    report.inProgress.lines.find((one) => one.rule === 'unplanned');

  it('shows unplanned work as a share of what the team finished in the period: what happened, not a reserve', () => {
    const report = buildReport(
      input({
        history: [
          finished('S-1', 2, 'slice'),
          finished('S-2', 3, 'slice'),
          finished('D-1', 4, 'defect'),
          // Finished before the period: not this report's.
          finished('D-2', 30, 'defect'),
          // Not finished: still in build.
          history('D-3', [['in-build', 2]], 'defect'),
        ],
      }),
    );
    expect(unplanned(report)).toEqual({
      rule: 'unplanned',
      ref: null,
      says: 'Unplanned work: 1 of the 3 items the team finished in the period was a defect. Finished means reaching «ready-for-release». Only defects can be counted as unplanned: the tracker carries no mark of urgency on a slice.',
      quoted: [],
    });
  });

  it('gives the share as a percentage as well once enough was finished for one to mean something', () => {
    const report = buildReport(
      input({
        history: [
          ...[1, 2, 3, 4].map((n) => finished(`S-${n}`, n, 'slice')),
          finished('D-1', 2, 'defect'),
          finished('D-2', 3, 'defect'),
        ],
      }),
    );
    expect(unplanned(report)?.says).toMatch(
      /^Unplanned work: 2 of the 6 items the team finished in the period \(33%\) were defects\./,
    );
  });

  it('says n/a, and why, where unplanned work cannot be known', () => {
    expect(unplanned(buildReport(input({ history: null, flow: null, forecast: null })))?.says).toBe(
      'Unplanned work: n/a: the history of the tracker could not be read.',
    );
    expect(unplanned(buildReport(input({ defectsRead: false })))?.says).toBe(
      'Unplanned work: n/a: this tracker reads no defects, so unplanned work cannot be told from planned.',
    );
    expect(unplanned(buildReport(input({ history: [history('S-1', [['in-build', 2]])] })))?.says).toBe(
      'Unplanned work: n/a: nothing reached «ready-for-release» in the period, so there is no share to give.',
    );
  });

  it('says so when the counts could not be read', () => {
    const report = buildReport(input({ columns: null }));
    expect(report.inProgress.notes).toContain("The board's counts against its limits could not be read.");
  });
});

describe('part 3, the forecast', () => {
  it('is a range for each of the next slices, with what it rests on', () => {
    const report = buildReport(input());
    expect(report.forecast.why).toBeNull();
    expect(report.forecast.basis).toMatch(
      /^From the slices released in each of the last 8 whole weeks \(10 in all\), by 2,000 seeded trials\./,
    );
    expect(report.forecast.lines.map((one) => one.ref?.key)).toEqual(['CLAIM-4', 'CLAIM-1', 'CLAIM-2']);
    for (const line of report.forecast.lines) {
      expect(line.says).toMatch(
        /^Number \d in line, now «[a-z-]+»: 50% by \d{4}-\d{2}-\d{2}, 85% by \d{4}-\d{2}-\d{2}\.$/,
      );
    }
  });

  it('is n/a with the reason when there is too little history', () => {
    const report = buildReport(
      input({ forecast: { made: forecast({ weekly: [1, 1], count: 3, from: now }), queue: ['CLAIM-4'] } }),
    );
    expect(report.forecast.why).toMatch(/^n\/a: 2 whole weeks of history/);
    expect(report.forecast.lines).toEqual([]);
  });
});

describe('part 4, decisions needed', () => {
  const specify = {
    read: new Map([
      [
        'CLAIM-2',
        {
          openQuestions: [
            question('Q1'),
            question('Q2', { changesBuild: false }),
            question('Q3', { state: 'answered', decisionId: 'D1' }),
          ],
          decisions: [],
        },
      ],
    ]),
    notRead: 0,
    unreadable: [],
  };

  it('lists open questions whose answer would change what gets built, with who would know', () => {
    const report = buildReport(input({ specify }));
    const lines = report.decisionsNeeded.lines.filter((one) => one.rule === 'open-question');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      ref: { key: 'CLAIM-2' },
      says: 'An open question whose answer would change what gets built.',
      quoted: ['Question Q1?', 'Who would know: Dana Whitlock, the claims manager'],
      by: null,
    });
  });

  it('gives the release date as the date by which it matters, where the slice is in a release that is due', () => {
    const report = buildReport(
      input({
        specify,
        release: {
          flagLevel: 'gradual',
          rungs: new Map(),
          decisions: new Map(),
          due: [
            {
              version: {
                id: '10012',
                name: '2026.12',
                released: false,
                releaseDate: '2026-12-03',
                description: '',
              },
              slices: ['CLAIM-2', 'CLAIM-4'],
              cut: false,
            },
          ],
          notes: [],
        },
      }),
    );
    expect(report.decisionsNeeded.lines.find((one) => one.rule === 'open-question')?.by).toBe('2026-12-03');
    const undecided = report.decisionsNeeded.lines.find((one) => one.rule === 'release-undecided');
    expect(undecided).toMatchObject({
      ref: { kind: 'release', key: '10012', title: '2026.12', url: null },
      says: 'Due on 2026-12-03. No decision to release, or not to, is recorded on either of its 2 slices.',
      by: '2026-12-03',
    });
  });

  it('does not ask for a release decision that is already recorded', () => {
    const report = buildReport(
      input({
        release: {
          flagLevel: 'gradual',
          rungs: new Map(),
          decisions: new Map([['CLAIM-4', [releaseDecision(1)]]]),
          due: [
            {
              version: {
                id: '10012',
                name: '2026.12',
                released: false,
                releaseDate: '2026-12-03',
                description: '',
              },
              slices: ['CLAIM-2', 'CLAIM-4'],
              cut: false,
            },
          ],
          notes: [],
        },
      }),
    );
    expect(report.decisionsNeeded.lines.some((one) => one.rule === 'release-undecided')).toBe(false);
  });

  it('lists what is blocked with what is in its way, and no date when none is known', () => {
    const report = buildReport(
      input({
        blocked: [
          {
            key: 'CLAIM-2',
            title: 'Title of CLAIM-2',
            stage: 'ready',
            defect: false,
            url: null,
            blockers: [{ key: 'OPS-7', title: 'Look into the old export' }],
            more: 2,
          },
        ],
      }),
    );
    expect(report.decisionsNeeded.lines).toEqual([
      {
        rule: 'blocked',
        ref: {
          kind: 'slice',
          key: 'CLAIM-2',
          title: 'Title of CLAIM-2',
          url: 'https://jira.example/browse/CLAIM-2',
        },
        says: 'Blocked while «ready», by 3 things. The first:',
        quoted: ['OPS-7 Look into the old export'],
        by: null,
      },
    ]);
  });

  it('puts what has a date first, soonest first', () => {
    const report = buildReport(
      input({
        specify,
        blocked: [
          {
            key: 'CLAIM-4',
            title: 't',
            stage: 'in-testing',
            defect: false,
            url: null,
            blockers: [{ key: null, title: 'Flagged' }],
            more: 0,
          },
        ],
        release: {
          flagLevel: 'gradual',
          rungs: new Map(),
          decisions: new Map(),
          due: [
            {
              version: {
                id: '10012',
                name: '2026.12',
                released: false,
                releaseDate: '2026-12-03',
                description: '',
              },
              slices: ['CLAIM-4'],
              cut: false,
            },
          ],
          notes: [],
        },
      }),
    );
    expect(report.decisionsNeeded.lines.map((one) => [one.rule, one.by])).toEqual([
      ['release-undecided', '2026-12-03'],
      ['blocked', '2026-12-03'],
      ['open-question', null],
    ]);
  });

  it('says which modules are off, so that an empty part is not read as nothing to decide', () => {
    const report = buildReport(input());
    expect(report.decisionsNeeded.notes.join(' ')).toMatch(/Specify module is off/);
    expect(report.decisionsNeeded.notes.join(' ')).toMatch(/release module is off/);
  });
});

describe('part 5, what has changed', () => {
  it('lists the decisions recorded in the period, each with its why and who recorded it', () => {
    const report = buildReport(
      input({
        specify: {
          read: new Map([
            [
              'CLAIM-2',
              {
                openQuestions: [],
                decisions: [decision('D1', 2), decision('D2', 40), decision('D3', 1, { why: '' })],
              },
            ],
          ]),
          notRead: 3,
          unreadable: ['CLAIM-9'],
        },
      }),
    );
    expect(report.changed.lines.map((one) => [one.says, ...one.quoted])).toEqual([
      [`Decided on ${ago(1).slice(0, 10)}, with no reason recorded.`, 'Decision D3', 'Recorded by Asha Rao'],
      [
        `Decided on ${ago(2).slice(0, 10)}.`,
        'Decision D1',
        'Why: Because the old export is enough',
        'Recorded by Asha Rao',
      ],
    ]);
    expect(report.changed.notes.join(' ')).toMatch(/3 slices' specifications were not read/);
    expect(report.changed.notes.join(' ')).toMatch(/could not be read: CLAIM-9/);
  });

  it('lists a release decision once however many slices hold it, and tells a reversal from the one before', () => {
    const first = releaseDecision(20, { decision: 'release' });
    const second = releaseDecision(2, {
      decision: 'do-not-release',
      reason: 'A defect was found',
      by: 'Sam Ortiz',
      email: 'sam@example.com',
    });
    const report = buildReport(
      input({
        release: {
          flagLevel: 'gradual',
          rungs: new Map(),
          decisions: new Map([
            ['CLAIM-4', [first, second]],
            ['CLAIM-1', [second]],
          ]),
          due: [],
          notes: [],
        },
      }),
    );
    expect(report.changed.lines).toHaveLength(1);
    expect(report.changed.lines[0]).toMatchObject({
      rule: 'reversal',
      ref: { kind: 'release', key: '10012', title: '2026.12' },
      says: `Reversed on ${ago(2).slice(0, 10)}: now do not release, where it was release on ${ago(20).slice(0, 10)}.`,
      quoted: ['A defect was found', 'Recorded by Sam Ortiz'],
    });
  });
});

describe('the whole report', () => {
  it('names people only where a decision or a question was recorded with their name', () => {
    const report = buildReport(
      input({
        slices: input().slices.map((one) => ({ ...one, owningTeam: 'claims' })),
        specify: {
          read: new Map([['CLAIM-2', { openQuestions: [question('Q1')], decisions: [decision('D1', 2)] }]]),
          notRead: 0,
          unreadable: [],
        },
      }),
    );
    const outside = JSON.stringify({ ...report, decisionsNeeded: null, changed: null });
    expect(outside).not.toMatch(/Asha|Dana|Morgan/);
    expect(JSON.stringify(report.trends)).not.toMatch(/Asha|Dana/);
  });

  it('gives the trends as words with their figures', () => {
    const report = buildReport(input());
    expect(report.trends.map((one) => one.label)).toContain('Slices released');
    for (const trend of report.trends) expect(trend.says.length).toBeGreaterThan(0);
  });

  it('is the same for the same input', () => {
    expect(buildReport(input())).toEqual(buildReport(input()));
  });

  it('carries hostile text from a ticket only as a title or in quotation, never in its own words', () => {
    const evil = '<script>x</script> [a](https://evil.example)';
    const report = buildReport(
      input({
        slices: [
          slice('QUOTE-6', 'released', { title: evil, intent: evil }),
          slice('CLAIM-1', 'in-build', { title: evil }),
        ],
        featureTitles: new Map([['QUOTE', evil]]),
        blocked: [
          {
            key: 'CLAIM-1',
            title: evil,
            stage: 'in-build',
            defect: false,
            url: null,
            blockers: [{ key: null, title: evil }],
            more: 0,
          },
        ],
      }),
    );
    const said = [
      ...report.delivered.groups.flatMap((group) => group.lines),
      ...report.inProgress.lines,
      ...report.forecast.lines,
      ...report.decisionsNeeded.lines,
      ...report.changed.lines,
    ].map((one) => one.says);
    expect(said.join('\n')).not.toContain('script');
    expect(reportMarkdown(report)).not.toContain('<script>');
  });

  it('bounds every part', () => {
    const many = Array.from({ length: 200 }, (_, i) => slice(`CLAIM-${i + 100}`, 'in-build'));
    const report = buildReport(input({ slices: many }));
    expect(() => ReportSchema.parse(report)).not.toThrow();
    expect(report.inProgress.notes.join(' ')).toMatch(/more are not listed/);
  });
});

const _unused: Defect[] = [];
void _unused;
