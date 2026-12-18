import { expect, test } from 'vitest';
import { TrackerProblemSchema } from './contract.js';
import {
  isClaimed,
  isInDelivery,
  isNotStarted,
  isReleased,
  isTeamDone,
  STAGES,
  type Stage,
  StageSchema,
  StageWrittenSchema,
  sliceStage,
  stageIndex,
  stageWritten,
} from './stage.js';

test("the book's slice status line is in order, and the task stages that are not a slice's sit where they always did", () => {
  expect(STAGES).toEqual([
    'backlog',
    'proposed',
    'being-sliced',
    'sliced',
    'committed',
    'shaping',
    'specifying',
    'planning',
    'ready',
    'in-build',
    'in-review',
    'handover',
    'in-testing',
    'proved',
    'deployed',
    'released',
    'closed',
  ]);
  // The book's twelve, in the book's order.
  const book = [
    'proposed',
    'being-sliced',
    'sliced',
    'committed',
    'specifying',
    'planning',
    'in-build',
    'in-testing',
    'proved',
    'deployed',
    'released',
    'closed',
  ] as const;
  expect(book.map(stageWritten)).toEqual([
    'proposed',
    'selected',
    'sliced',
    'committed',
    'specifying',
    'planning',
    'in-build',
    'in-testing',
    'proved',
    'deployed',
    'released',
    'closed',
  ]);
  for (let i = 1; i < book.length; i += 1) {
    expect(stageIndex(book[i] as Stage)).toBeGreaterThan(stageIndex(book[i - 1] as Stage));
  }
});

test('done for the team is proved or beyond, and nothing before it', () => {
  expect(STAGES.filter(isTeamDone)).toEqual(['proved', 'deployed', 'released', 'closed']);
});

test('a list of released slices that was cut has a problem code of its own', () => {
  expect(TrackerProblemSchema.parse({ code: 'too_many_released', message: 'cut' }).code).toBe(
    'too_many_released',
  );
});

test('not started is every stage before specifying: a claimed slice has started', () => {
  expect(STAGES.filter(isNotStarted)).toEqual(['backlog', 'proposed', 'being-sliced', 'sliced', 'committed']);
  expect(isNotStarted('specifying')).toBe(false);
  expect(isNotStarted('planning')).toBe(false);
});

test('released, for every rule that says so, is released and closed alike', () => {
  expect(STAGES.filter(isReleased)).toEqual(['released', 'closed']);
});

test('the stage is written "selected"; being-shaped and being-sliced, the earlier spellings, still read', () => {
  expect(stageWritten('being-sliced')).toBe('selected');
  for (const stage of STAGES.filter((s) => s !== 'being-sliced')) expect(stageWritten(stage)).toBe(stage);
  expect(StageWrittenSchema.parse('selected')).toBe('being-sliced');
  expect(StageWrittenSchema.parse('being-shaped')).toBe('being-sliced');
  expect(StageWrittenSchema.parse('being-sliced')).toBe('being-sliced');
  expect(StageWrittenSchema.parse('sliced')).toBe('sliced');
  expect(StageWrittenSchema.parse('in-build')).toBe('in-build');
  expect(StageWrittenSchema.safeParse('shaped').success).toBe(false);
});

test('the new stage names are written as they are, and read', () => {
  for (const name of ['specifying', 'planning', 'proved', 'deployed'] as const) {
    expect(stageWritten(name)).toBe(name);
    expect(StageSchema.parse(name)).toBe(name);
    expect(StageWrittenSchema.parse(name)).toBe(name);
  }
});

test('every stage name that was stored or configured before the board changed still reads', () => {
  const before = [
    'backlog',
    'proposed',
    'being-sliced',
    'committed',
    'ready',
    'in-build',
    'in-review',
    'handover',
    'in-testing',
    'ready-for-release',
    'in-release-testing',
    'released',
    'closed',
  ];
  const now: Record<string, string> = {
    'ready-for-release': 'proved',
    'in-release-testing': 'proved',
  };
  for (const name of before) {
    // Each reads, as itself where it is still a stage, and as the stage that replaced it where not.
    expect(StageSchema.parse(name)).toBe(now[name] ?? name);
    expect(StageWrittenSchema.parse(name)).toBe(now[name] ?? name);
  }
});

test('ready for release and in release testing are read as proved: the wait for a deployment is outside the team clock', () => {
  expect(StageWrittenSchema.parse('ready-for-release')).toBe('proved');
  expect(StageWrittenSchema.parse('in-release-testing')).toBe('proved');
  expect((STAGES as readonly string[]).includes('ready-for-release')).toBe(false);
  expect((STAGES as readonly string[]).includes('in-release-testing')).toBe(false);
});

test('for a slice, ready reads as planning, in review as in build and handover as in testing', () => {
  expect(sliceStage('ready')).toBe('planning');
  expect(sliceStage('in-review')).toBe('in-build');
  expect(sliceStage('handover')).toBe('in-testing');
  // Everything else is itself.
  for (const stage of STAGES.filter((s) => !['ready', 'in-review', 'handover'].includes(s))) {
    expect(sliceStage(stage)).toBe(stage);
  }
});

test('claimed is shaping to proved: a team has taken the slice and it has not been deployed', () => {
  expect(STAGES.filter(isClaimed)).toEqual([
    'shaping',
    'specifying',
    'planning',
    'ready',
    'in-build',
    'in-review',
    'handover',
    'in-testing',
    'proved',
  ]);
  expect(isClaimed('sliced')).toBe(false);
  expect(isClaimed('committed')).toBe(false);
  expect(isClaimed('deployed')).toBe(false);
  // The earlier name still answers the same.
  for (const stage of STAGES) expect(isInDelivery(stage)).toBe(isClaimed(stage));
});
