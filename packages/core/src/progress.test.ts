import { expect, test } from 'vitest';
import { sliceProgress } from './progress.js';
import type { Stage } from './stage.js';

test('ready-for-release counts as done for the team', () => {
  const t = (stage: Stage) => ({ key: 'k', sliceKey: 'S-1', title: 't', stage, repo: null });
  expect(sliceProgress([t('in-build'), t('ready-for-release'), t('released')])).toEqual({
    total: 3,
    teamDone: 2,
  });
  expect(sliceProgress([])).toEqual({ total: 0, teamDone: 0 });
});
