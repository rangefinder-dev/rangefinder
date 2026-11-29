import { expect, test } from 'vitest';
import { TrackerProblemSchema } from './contract.js';
import {
  isClaimed,
  isInDelivery,
  isNotStarted,
  isReleased,
  isTeamDone,
  STAGES,
  StageSchema,
  StageWrittenSchema,
  stageIndex,
  stageWritten,
} from './stage.js';

test('in release testing sits between ready for release and released', () => {
  expect(STAGES.slice(-4, -1)).toEqual(['ready-for-release', 'in-release-testing', 'released']);
  expect(StageSchema.parse('in-release-testing')).toBe('in-release-testing');
  expect(stageIndex('in-release-testing')).toBe(stageIndex('ready-for-release') + 1);
  expect(stageIndex('released')).toBe(stageIndex('in-release-testing') + 1);
});

test('done for the team is ready for release or beyond, and nothing before it', () => {
  expect(STAGES.filter(isTeamDone)).toEqual([
    'ready-for-release',
    'in-release-testing',
    'released',
    'closed',
  ]);
});

test('a list of released slices that was cut has a problem code of its own', () => {
  expect(TrackerProblemSchema.parse({ code: 'too_many_released', message: 'cut' }).code).toBe(
    'too_many_released',
  );
});

test("the book's upstream stages sit between backlog and ready, and closed comes after released", () => {
  expect(STAGES).toEqual([
    'backlog',
    'proposed',
    'being-sliced',
    'sliced',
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
  ]);
});

test('not started is every stage before ready, and nothing from ready on', () => {
  expect(STAGES.filter(isNotStarted)).toEqual(['backlog', 'proposed', 'being-sliced', 'sliced', 'committed']);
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
  for (const name of before) {
    expect(StageSchema.parse(name)).toBe(name);
    expect(StageWrittenSchema.parse(name)).toBe(name);
  }
});

test('claimed is the board name for in build until it is out; ready stays under committed, a choice', () => {
  expect(STAGES.filter(isClaimed)).toEqual([
    'in-build',
    'in-review',
    'handover',
    'in-testing',
    'ready-for-release',
    'in-release-testing',
  ]);
  expect(isClaimed('ready')).toBe(false);
  expect(isClaimed('sliced')).toBe(false);
  // The earlier name still answers the same.
  for (const stage of STAGES) expect(isInDelivery(stage)).toBe(isClaimed(stage));
});
