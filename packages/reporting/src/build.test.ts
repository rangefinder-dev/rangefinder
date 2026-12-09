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
    defectsRead: true,
  });
  return {
    now,
    period,
    periodNote: null,
    unknown: null,
    caveats: [],
    blockedMore: 0,
    queueMore: 0,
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

  it('names by key and date a slice released in the period that the tracker no longer lists', () => {
    const report = buildReport(input({ slices: input().slices.filter((one) => one.key !== 'QUOTE-6') }));
    expect(report.delivered.groups).toEqual([]);
    expect(report.delivered.unlisted).toEqual([
      {
        rule: 'delivered-unlisted',
        ref: { kind: 'slice', key: 'QUOTE-6', title: '', url: null },
        says: `Released on ${ago(3).slice(0, 10)}. Known from the history alone: the tracker no longer lists it, so its title and feature are not known.`,
        quoted: [],
      },
    ]);
  });

  it('puts rework beside what was delivered, for the same period, each figure n/a where it is not known', () => {
    const more = [
      history('D-1', [['backlog', 2]], 'defect'),
      history('D-2', [['backlog', 40]], 'defect'),
      history('S-1', [
        ['in-review', 9],
        ['in-build', 4],
      ]),
      history('S-2', [
        ['released', 20],
        ['in-build', 5],
      ]),
    ];
    const report = buildReport(input({ history: [...histories, ...more] }));
    expect(report.delivered.rework).toBe(
      'Rework in the same period: 1 defect raised; 2 moves back to an earlier stage; 1 slice reopened after release.',
    );
    expect(
      buildReport(input({ history: [...histories, ...more], defectsRead: false })).delivered.rework,
    ).toBe(
      'Rework in the same period: defects raised n/a (this tracker reads no defects); 2 moves back to an earlier stage; 1 slice reopened after release.',
    );
    // A pointer to the reviews, only where rework is known, and never a finding.
    expect(report.delivered.reworkLook).toMatch(/look next at the reviews and the findings they decline/);
    expect(report.delivered.reworkLook).toMatch(/cannot say why/);
    expect(
      buildReport(input({ history: null, flow: null, forecast: null })).delivered.reworkLook,
    ).toBeUndefined();
    expect(buildReport(input({ history: null, flow: null, forecast: null })).delivered.rework).toBe(
      'Rework in the same period: n/a: the history of the tracker could not be read.',
    );
  });

  it('does not count a release or a step back outside the period, the last moment of it excluded', () => {
    const report = buildReport(
      input({
        period: { since: new Date(now.getTime() - 10 * DAY), until: new Date(now.getTime() - 3 * DAY) },
      }),
    );
    // QUOTE-6 was released exactly as the period ended: it is the next period's.
    expect(report.delivered.groups).toEqual([]);
  });

  it('says that nothing is known, and why, where nothing was read for the team: never that nothing happened', () => {
    const unknown =
      'No ticket carries the team "Claims". Team names are matched exactly: there is a team "claims". The teams that exist: claims, sales.';
    const report = buildReport(
      input({ unknown, history: [], slices: [], columns: null, forecast: null, flow: null }),
    );
    expect(report.delivered.groups).toEqual([]);
    expect(report.delivered.notes).toEqual([`What was delivered is not known for this team. ${unknown}`]);
    expect(report.delivered.rework).toBe('Rework in the same period: n/a: nothing is known for this team.');
    expect(report.inProgress.lines).toEqual([]);
    expect(report.inProgress.notes).toEqual([`What is in progress is not known for this team. ${unknown}`]);
    expect(report.forecast.why).toBe('n/a: nothing is known for this team.');
    const text = reportMarkdown(report);
    expect(text).not.toMatch(/Nothing was released|Nothing is being worked on|Unplanned work/);
    expect(text).toContain('The teams that exist: claims, sales.');
  });

  it('puts what weakens the figures beside them, in parts 1, 2 and 3, not at the foot', () => {
    const caveat = '2 tickets have in their past "Waiting", a status that is not mapped.';
    const report = buildReport(input({ caveats: [caveat] }));
    expect(report.delivered.notes).toContain(caveat);
    expect(report.inProgress.notes).toContain(caveat);
    expect(report.forecast.notes).toContain(caveat);
    expect(report.missing).not.toContain(caveat);
  });
});

describe('part 1, delivered, continued', () => {
  it('keeps the feature group', () => {
    expect(buildReport(input()).delivered.groups).toHaveLength(1);
  });
});

describe('part 2, in progress', () => {
  it('holds each column against its limit, in what the limit counts, and says what is over', () => {
    const report = buildReport(input());
    expect(texts(report.inProgress.lines.filter((one) => one.rule === 'column'))).toEqual([
      'Planning: 1 of 6 tasks.',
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
        ['proved', days],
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
      // Each side of the share says exactly what it counts.
      says: 'Unplanned work: of the 2 slices and 1 defect that reached «proved» in the period, the 1 defect was unplanned. Only defects can be counted as unplanned: the tracker carries no mark of urgency on a slice.',
      quoted: [],
    });
  });

  it('ends the share at proved: one still in testing, or only deployed past it, is judged by its first entry into proved', () => {
    const report = buildReport(
      input({
        history: [
          finished('S-1', 2, 'slice'),
          // Still in testing: not finished by the team's measure.
          history('D-1', [['in-testing', 2]], 'defect'),
          // Reached proved, then went on: counted once, at proved.
          history(
            'D-2',
            [
              ['in-build', 6],
              ['proved', 4],
              ['deployed', 1],
            ],
            'defect',
          ),
        ],
      }),
    );
    expect(unplanned(report)?.says).toMatch(
      /^Unplanned work: of the 1 slice and 1 defect that reached «proved» in the period, the 1 defect was unplanned\./,
    );
  });

  it('a spike and enabling work are not slices: neither is in the count of slices finished, nor in the share', () => {
    const report = buildReport(
      input({
        history: [
          finished('S-1', 2, 'slice'),
          finished('D-1', 4, 'defect'),
          { ...finished('K-1', 2, 'slice'), kind: 'spike' },
          { ...finished('K-2', 3, 'slice'), kind: 'enabling' },
        ],
      }),
    );
    expect(unplanned(report)?.says).toMatch(
      /^Unplanned work: of the 1 slice and 1 defect that reached «proved» in the period, the 1 defect was unplanned\./,
    );
  });

  it('counts as reaching it only what its history shows entering it, and no task', () => {
    const report = buildReport(
      input({
        history: [
          finished('S-1', 2, 'slice'),
          // Created already there: its history shows no entry.
          history('S-9', [['proved', 2]]),
          { ...finished('T-1', 2, 'slice'), kind: 'task' },
        ],
      }),
    );
    expect(unplanned(report)?.says).toMatch(
      /^Unplanned work: of the 1 slice and 0 defects that reached «proved» in the period, none was unplanned\./,
    );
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
      /^Unplanned work: of the 4 slices and 2 defects that reached «proved» in the period, the 2 defects were unplanned \(33% of the 6\)\./,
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
      'Unplanned work: n/a: nothing reached «proved» in the period, so there is no share to give.',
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
      /From the slices released in each of the last 8 whole weeks \(10 in all\), by 2,000 seeded trials:/,
    );
    expect(report.forecast.lines.map((one) => one.ref?.key)).toEqual(['CLAIM-4', 'CLAIM-1', 'CLAIM-2']);
    for (const line of report.forecast.lines) {
      expect(line.says).toMatch(
        /^Number \d in line, now «[a-z-]+»: (50% by \d{4}-\d{2}-\d{2}, 85% by \d{4}-\d{2}-\d{2}\.|by \d{4}-\d{2}-\d{2}\. The history was too regular to give a range: [a-z0-9 ]+\.)$/,
      );
    }
  });

  it('says whose rate it is: the team shown, or every team together', () => {
    expect(buildReport(input({ team: 'claims' })).forecast.basis).toMatch(
      /This is the rate of the team this report is for, from its own weeks\./,
    );
    expect(buildReport(input({ team: null })).forecast.basis).toMatch(
      /This is the rate of every team's weeks added together\./,
    );
  });

  it('says "small sample" when few slices were released in the weeks it rests on', () => {
    const few = forecast({ weekly: [1, 0, 1, 0, 0, 1, 0, 1], count: 3, from: now });
    const report = buildReport(input({ forecast: { made: few, queue: ['CLAIM-4', 'CLAIM-1'] } }));
    expect(report.forecast.basis).toMatch(/Small sample: only 4 slices were released in these 8 weeks/);
    expect(report.forecast.basis).toMatch(/read the range as wide/);
    expect(buildReport(input()).forecast.basis).not.toMatch(/Small sample/);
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

  it('tells a decision recorded in place of an earlier one as a change, with the one it replaced; the earlier one is still listed in its own period', () => {
    const report = buildReport(
      input({
        specify: {
          read: new Map([
            [
              'CLAIM-2',
              {
                openQuestions: [],
                decisions: [decision('D1', 3), decision('D2', 1, { replaces: 'D1' })],
              },
            ],
          ]),
          notRead: 0,
          unreadable: [],
        },
      }),
    );
    expect(report.changed.lines.map((one) => [one.rule, one.says, ...one.quoted])).toEqual([
      [
        'reversal',
        `Decided on ${ago(1).slice(0, 10)}, in place of the decision of ${ago(3).slice(0, 10)}.`,
        'Decision D2',
        'Why: Because the old export is enough',
        'In place of: Decision D1',
        'Recorded by Asha Rao',
      ],
      [
        'decision',
        `Decided on ${ago(3).slice(0, 10)}. Replaced on ${ago(1).slice(0, 10)} by a later decision.`,
        'Decision D1',
        'Why: Because the old export is enough',
        'Recorded by Asha Rao',
      ],
    ]);
    expect(report.changed.notes).toContain(
      'A decision in a specification is told as a change only where it was recorded in place of an earlier one.',
    );
    expect(report.changed.notes.join(' ')).not.toMatch(/does not say which earlier one it replaces/);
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

describe('the review pass', () => {
  const aged = (key: string, stage: Stage, days: number): StageHistory => history(key, [[stage, days]]);
  /** Five slices that each spent a day in ready and a day in build, so that both stages have a typical stay. */
  const typical = [1, 2, 3, 4, 5].map((n) =>
    history(`T-${n}`, [
      ['ready', 20 + n],
      ['in-build', 19 + n],
      ['in-review', 18 + n],
    ]),
  );
  const flowOf = (items: StageHistory[]): FlowMeasures =>
    flowMeasures({
      history: items,
      since: historySince(now, 12),
      now,
      limits: { ready: 6, 'in-build': 4, 'in-review': null, handover: null, 'in-testing': 3 },
      countBy: 'slice',
      defectsRead: true,
    });

  it('lists what is ageing in ready as well as in the later stages, with the days it was blocked where known', () => {
    const items = [...typical, { ...aged('CLAIM-2', 'ready', 9), blocked: [{ from: ago(4), to: ago(2) }] }];
    const report = buildReport(input({ history: items, flow: flowOf(items) }));
    const line = report.inProgress.lines.find((one) => one.rule === 'ageing-ready');
    expect(line?.ref?.key).toBe('CLAIM-2');
    expect(line?.says).toBe(
      '«planning» for 9 days: longer than 85 in a hundred finished stays there (1 day). Blocked for 2 of them.',
    );
  });

  it('says of the forecast that it is a range and not a commitment, and that the week under way is not counted', () => {
    const report = buildReport(input());
    expect(report.forecast.basis).toMatch(
      /^A range worked out from the weeks that have been, not a commitment\./,
    );
    expect(report.forecast.basis).toMatch(
      /The week now under way is not counted, so a date may be up to a week late\./,
    );
  });

  it('gives one date, and says why, where the history was too regular to give a range', () => {
    const report = buildReport(
      input({
        forecast: { made: forecast({ weekly: [1, 1, 1, 1, 1, 1], count: 1, from: now }), queue: ['CLAIM-4'] },
      }),
    );
    expect(report.forecast.lines[0]?.says).toBe(
      'Number 1 in line, now «in-testing»: by 2026-12-06. The history was too regular to give a range: half of the trials and 85 in a hundred end in the same week.',
    );
  });

  it('gives a range without an end, never one confident date, where 85 in a hundred trials did not get there', () => {
    const made = forecast({ weekly: [0, 0, 0, 0, 0, 1], count: 1, from: now, horizonWeeks: 6 });
    expect(made.items[0]?.p50).not.toBeNull();
    expect(made.items[0]?.p85).toBeNull();
    const report = buildReport(input({ forecast: { made, queue: ['CLAIM-4'] } }));
    expect(report.forecast.lines[0]?.says).toMatch(
      /^Number 1 in line, now «in-testing»: from \d{4}-\d{2}-\d{2}, with no end within the horizon: fewer than 85 in a hundred trials got there\.$/,
    );
  });

  it('marks a blocked slice as blocked in its line of the forecast', () => {
    const report = buildReport(
      input({
        blocked: [
          {
            key: 'CLAIM-1',
            title: 't',
            stage: 'in-build',
            defect: false,
            url: null,
            blockers: [{ key: null, title: 'Flagged' }],
            more: 0,
          },
        ],
      }),
    );
    expect(report.forecast.lines.find((one) => one.ref?.key === 'CLAIM-1')?.says).toMatch(
      /^Number 2 in line, now «in-build», blocked: /,
    );
    expect(report.forecast.lines.find((one) => one.ref?.key === 'CLAIM-4')?.says).not.toMatch(/blocked/);
  });

  it('calls a blocked defect a defect', () => {
    const report = buildReport(
      input({
        blocked: [
          {
            key: 'QUOTE-70',
            title: 'Rounding',
            stage: 'ready',
            defect: true,
            url: null,
            blockers: [{ key: 'LEGAL-4', title: 'Terms' }],
            more: 0,
          },
        ],
      }),
    );
    expect(report.decisionsNeeded.lines[0]).toMatchObject({
      ref: { kind: 'defect', key: 'QUOTE-70' },
      says: 'A defect, blocked while «ready», by:',
    });
  });

  it('says by how many a list was cut', () => {
    const report = buildReport(input({ blockedMore: 3, queueMore: 1 }));
    expect(report.decisionsNeeded.notes).toContain(
      '3 more blocked slices or defects are not listed here: the morning summary lists 10.',
    );
    expect(report.forecast.notes).toContain(
      '1 more committed slice is not forecast: the forecast is given for the first 3.',
    );
  });

  it('cuts every piece of text to its bound before the report is checked, so a long one never breaks it', () => {
    const long = 'x'.repeat(5000);
    const report = buildReport(
      input({
        team: long,
        slices: [
          slice('QUOTE-6', 'released', { title: long, intent: long }),
          slice('CLAIM-2', 'ready', { title: long }),
        ],
        featureTitles: new Map([['QUOTE', long]]),
        blocked: [
          {
            key: 'CLAIM-2',
            title: long,
            stage: 'ready',
            defect: false,
            url: null,
            blockers: [{ key: long, title: long }],
            more: 0,
          },
        ],
        specify: {
          read: new Map([
            [
              'CLAIM-2',
              {
                openQuestions: [question('Q1', { question: long, whoKnows: long })],
                decisions: [decision('D1', 2, { what: long, why: long, by: long })],
              },
            ],
          ]),
          notRead: 0,
          unreadable: [long],
        },
        release: {
          flagLevel: 'none',
          rungs: new Map(),
          decisions: new Map([['CLAIM-2', [releaseDecision(2, { reason: long, by: long, release: long })]]]),
          due: [],
          notes: [long],
        },
        caveats: [long],
        missing: [long],
        periodNote: long,
        unknown: null,
      }),
    );
    expect(ReportSchema.safeParse(report).success).toBe(true);
  });

  it('gets the singular right', () => {
    const report = buildReport(
      input({
        history: [
          history('S-1', [
            ['in-review', 9],
            ['in-build', 4],
          ]),
          history('D-1', [['backlog', 2]], 'defect'),
        ],
      }),
    );
    expect(report.delivered.rework).toBe(
      'Rework in the same period: 1 defect raised; 1 move back to an earlier stage; 0 slices reopened after release.',
    );
  });
});

describe('the review pass, continued', () => {
  it('says how many tickets were created already released, and does not list them as delivered', () => {
    const report = buildReport(
      input({
        history: [
          history('QUOTE-9', [['released', 2]]),
          history('QUOTE-6', [
            ['in-build', 20],
            ['released', 3],
          ]),
        ],
        slices: [...input().slices, slice('QUOTE-9', 'released')],
      }),
    );
    expect(report.delivered.groups.flatMap((group) => group.lines.map((one) => one.ref?.key))).toEqual([
      'QUOTE-6',
    ]);
    expect(report.delivered.notes).toContain(
      '1 ticket was created already released in the period (QUOTE-9): its history shows no release, so it is not listed as delivered.',
    );
  });

  it('gets one more blocked right', () => {
    expect(buildReport(input({ blockedMore: 1 })).decisionsNeeded.notes).toContain(
      '1 more blocked slice or defect is not listed here: the morning summary lists 10.',
    );
  });
});
