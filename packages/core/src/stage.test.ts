import { expect, test } from 'vitest';
import { TrackerProblemSchema } from './contract.js';
import { isTeamDone, STAGES, StageSchema, stageIndex } from './stage.js';

test('in release testing sits between ready for release and released', () => {
  expect(STAGES.slice(-3)).toEqual(['ready-for-release', 'in-release-testing', 'released']);
  expect(StageSchema.parse('in-release-testing')).toBe('in-release-testing');
  expect(stageIndex('in-release-testing')).toBe(stageIndex('ready-for-release') + 1);
  expect(stageIndex('released')).toBe(stageIndex('in-release-testing') + 1);
});

test('done for the team is ready for release or beyond, and nothing before it', () => {
  expect(STAGES.filter(isTeamDone)).toEqual(['ready-for-release', 'in-release-testing', 'released']);
});

test('a list of released slices that was cut has a problem code of its own', () => {
  expect(TrackerProblemSchema.parse({ code: 'too_many_released', message: 'cut' }).code).toBe(
    'too_many_released',
  );
});
