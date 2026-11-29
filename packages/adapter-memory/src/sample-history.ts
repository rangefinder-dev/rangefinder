import type { Stage, StageHistory } from '@rangefinder-dev/core';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Twelve weeks of the insurer's history, for the flow measures and the report: when each slice and
 * defect of the sample entered each stage, and the slices released earlier that the boards no
 * longer list. Invented, like the rest of the sample. Every time is so many days before the day the
 * sample was written as of, so the story is the same whatever day a demo is run on.
 *
 * The story it tells is an ordinary one: one or two slices out most weeks, two weeks with none,
 * two slices that went back from review to build, and more defects raised lately than before.
 * The slices known to the history alone were all released more than two weeks before, so a report
 * for the last week or two is of slices the sample lists.
 */

type Steps = ReadonlyArray<readonly [Stage, number]>;

/** A slice that went through delivery and was released so many days ago, with so long in each stage. */
function through(
  released: number,
  spent: readonly [number, number, number, number, number, number, number],
): Steps {
  const stages: Stage[] = [
    'committed',
    'ready',
    'in-build',
    'in-review',
    'in-testing',
    'ready-for-release',
    'in-release-testing',
  ];
  let ago = released + spent.reduce((sum, days) => sum + days, 0);
  const steps: Array<readonly [Stage, number]> = [];
  for (const [index, stage] of stages.entries()) {
    steps.push([stage, ago]);
    ago -= spent[index] as number;
  }
  return [...steps, ['released', released]];
}

/** The same, with a trip back from review to build on the way. */
function throughWithRework(released: number): Steps {
  return [
    ['committed', released + 31],
    ['ready', released + 26],
    ['in-build', released + 22],
    ['in-review', released + 15],
    ['in-build', released + 13],
    ['in-review', released + 9],
    ['in-testing', released + 6],
    ['ready-for-release', released + 3],
    ['released', released],
  ];
}

const SLICES: ReadonlyArray<readonly [string, string | null, Steps]> = [
  // Released before the boards' window: known to the history alone.
  ['QUOTE-80', 'sales', through(81, [4, 3, 6, 2, 3, 1, 1])],
  ['CLAIM-80', 'claims', through(75, [5, 4, 8, 3, 2, 2, 1])],
  ['QUOTE-81', 'sales', through(72, [3, 2, 5, 2, 2, 1, 2])],
  ['CLAIM-81', 'claims', through(66, [6, 5, 9, 4, 3, 2, 2])],
  ['QUOTE-82', 'sales', through(54, [4, 3, 7, 3, 2, 1, 1])],
  ['CLAIM-82', 'claims', through(51, [5, 2, 6, 2, 4, 2, 1])],
  ['QUOTE-83', 'sales', through(45, [2, 4, 5, 1, 2, 1, 1])],
  ['CLAIM-83', 'claims', throughWithRework(40)],
  ['QUOTE-84', 'sales', through(37, [3, 3, 6, 2, 3, 2, 2])],
  ['CLAIM-84', 'claims', through(31, [7, 4, 8, 3, 3, 1, 2])],
  ['QUOTE-85', 'sales', through(26, [4, 2, 5, 2, 2, 2, 1])],
  ['CLAIM-85', 'claims', through(17, [5, 5, 9, 3, 4, 2, 2])],
  ['QUOTE-86', 'sales', through(23, [3, 3, 6, 2, 2, 1, 1])],
  ['CLAIM-86', 'claims', through(22.5, [6, 4, 7, 4, 3, 2, 1])],
  // The slices of the sample itself: each ends where the sample says it stands.
  ['QUOTE-1', 'sales', through(20.87, [4, 4, 8, 3, 3, 2, 2])],
  ['QUOTE-6', 'sales', through(5.83, [3, 3, 6, 2, 3, 1, 2])],
  ['QUOTE-7', 'sales', [...through(33.9, [5, 3, 7, 2, 2, 2, 1]), ['closed', 9.875]]],
  [
    'CLAIM-1',
    'claims',
    [
      ['proposed', 60],
      ['being-sliced', 55],
      ['committed', 48],
      ['ready', 30],
      ['in-build', 21],
      ['in-review', 9],
      ['in-build', 6],
    ],
  ],
  [
    'CLAIM-2',
    'claims',
    [
      ['proposed', 40],
      ['committed', 20],
      ['ready', 6],
    ],
  ],
  [
    'QUOTE-2',
    'sales',
    [
      ['proposed', 35],
      ['committed', 18],
      ['ready', 8],
    ],
  ],
  ['OPS-7', null, [['backlog', 30]]],
  [
    'CLAIM-3',
    'claims',
    [
      ['committed', 30],
      ['ready', 20],
      ['in-build', 12],
      ['in-review', 3],
    ],
  ],
  [
    'CLAIM-4',
    'claims',
    [
      ['committed', 34],
      ['ready', 25],
      ['in-build', 18],
      ['in-review', 8],
      ['handover', 5],
      ['in-testing', 2],
    ],
  ],
  [
    'CLAIM-5',
    'claims',
    [
      ['committed', 28],
      ['ready', 19],
      ['in-build', 13],
      ['in-review', 6],
      ['handover', 1.5],
    ],
  ],
  [
    'QUOTE-3',
    'sales',
    [
      ['committed', 33],
      ['ready', 26],
      ['in-build', 20],
      ['in-review', 11],
      ['in-testing', 6],
      ['ready-for-release', 0.8],
    ],
  ],
  [
    'QUOTE-4',
    'sales',
    [
      ['committed', 36],
      ['ready', 29],
      ['in-build', 22],
      ['in-review', 14],
      ['in-testing', 9],
      ['ready-for-release', 2],
    ],
  ],
  [
    'QUOTE-5',
    'sales',
    [
      ['committed', 45],
      ['ready', 38],
      ['in-build', 30],
      ['in-review', 20],
      ['in-testing', 14],
      ['ready-for-release', 7],
      ['in-release-testing', 2],
    ],
  ],
  [
    'RENEW-1',
    'sales',
    [
      ['proposed', 30],
      ['being-sliced', 22],
      ['committed', 12],
      ['ready', 3],
    ],
  ],
  ['RENEW-2', 'sales', [['backlog', 25]]],
  [
    'CLAIM-20',
    'claims',
    [
      ['proposed', 26],
      ['being-sliced', 15],
      ['committed', 7],
    ],
  ],
  // A spike and enabling work: read as the slices are, and said to be what they are by the tracker.
  [
    'CLAIM-15',
    'claims',
    [
      ['proposed', 9],
      ['committed', 6],
    ],
  ],
  ['CLAIM-16', 'claims', [['proposed', 14]]],
  [
    'RENEW-3',
    'sales',
    [
      ['proposed', 20],
      ['being-sliced', 11],
    ],
  ],
  ['RENEW-4', 'sales', [['proposed', 18]]],
  ['END-1', 'sales', [['proposed', 14]]],
  ['END-2', 'sales', [['proposed', 14]]],
  [
    'ADDON-1',
    'sales',
    [
      ['proposed', 12],
      ['being-sliced', 9],
      ['sliced', 5],
    ],
  ],
  [
    'ADDON-2',
    'sales',
    [
      ['proposed', 12],
      ['being-sliced', 9],
      ['sliced', 5],
    ],
  ],
];

/** A defect raised so long ago, built, tested and released. */
const fixed = (raised: number, released: number): Steps => [
  ['backlog', raised],
  ['in-build', raised - 1],
  ['in-testing', released + 2],
  ['released', released],
];

const DEFECTS: ReadonlyArray<readonly [string, string | null, Steps]> = [
  ['CLAIM-73', 'claims', fixed(70, 62)],
  ['QUOTE-72', 'sales', fixed(58, 50)],
  ['CLAIM-74', 'claims', fixed(44, 39)],
  ['QUOTE-73', 'sales', fixed(38, 30)],
  ['QUOTE-74', 'sales', fixed(24, 16)],
  [
    'CLAIM-70',
    'claims',
    [
      ['backlog', 4],
      ['ready', 3],
      ['in-build', 1],
    ],
  ],
  [
    'CLAIM-71',
    null,
    [
      ['backlog', 3],
      ['ready', 2],
    ],
  ],
  [
    'QUOTE-70',
    'sales',
    [
      ['backlog', 9],
      ['ready', 6],
    ],
  ],
  [
    'CLAIM-72',
    'claims',
    [
      ['backlog', 12],
      ['in-build', 10],
      ['in-testing', 6],
      ['ready-for-release', 3],
      ['in-release-testing', 1],
    ],
  ],
  [
    'QUOTE-71',
    'sales',
    [
      ['backlog', 10],
      ['in-build', 8],
      ['in-testing', 5],
      ['ready-for-release', 3],
    ],
  ],
];

/** The times of a history, as so many days before `today`. */
export function historyOf(
  key: string,
  kind: 'slice' | 'defect',
  owningTeam: string | null,
  steps: Steps,
  today: number,
): StageHistory {
  return {
    key,
    kind,
    owningTeam,
    transitions: steps.map(([stage, ago]) => ({
      stage,
      at: new Date(today - Math.round(ago * DAY_MS)).toISOString(),
    })),
  };
}

/** The sample's history, as of `today` in milliseconds. */
export function sampleHistory(today: number): StageHistory[] {
  return [
    ...SLICES.map(([key, team, steps]) => historyOf(key, 'slice', team, steps, today)),
    ...DEFECTS.map(([key, team, steps]) => historyOf(key, 'defect', team, steps, today)),
  ];
}
