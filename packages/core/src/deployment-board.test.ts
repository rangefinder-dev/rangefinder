import { expect, test } from 'vitest';
import { type DeploymentCardInput, deploymentCanGo, placeOnDeploymentBoard } from './deployment-board.js';

const card = (over: Partial<DeploymentCardInput>): DeploymentCardInput => ({
  kind: 'task',
  stage: 'proved',
  sliceStage: 'in-testing',
  dark: false,
  urgent: false,
  blocked: false,
  ...over,
});

test('a defect not yet proved is Being fixed; one that is urgent is also in the top row', () => {
  expect(placeOnDeploymentBoard(card({ kind: 'defect', stage: 'in-build', sliceStage: null }))).toEqual({
    column: 'being-fixed',
    row: 'not-proved',
  });
  expect(
    placeOnDeploymentBoard(card({ kind: 'defect', stage: 'in-build', sliceStage: null, urgent: true })),
  ).toEqual({ column: 'being-fixed', row: 'blocking' });
});

test('a task is in pre-production while it is tested, ready to deploy when proved before its slice, and passed once its slice is proved', () => {
  expect(placeOnDeploymentBoard(card({ stage: 'in-testing' })).column).toBe('in-pre-production');
  expect(placeOnDeploymentBoard(card({ stage: 'handover' })).column).toBe('in-pre-production');
  expect(placeOnDeploymentBoard(card({ stage: 'proved', sliceStage: 'in-testing' })).column).toBe(
    'ready-to-deploy',
  );
  expect(placeOnDeploymentBoard(card({ stage: 'proved', sliceStage: 'proved' }))).toEqual({
    column: 'passed-pre-production',
    row: 'proved-scope',
  });
  // A task still being built is not on the board.
  expect(placeOnDeploymentBoard(card({ stage: 'in-build' })).column).toBeNull();
});

test('a blocked card goes to the top row; a dark one to the dark row once proved', () => {
  expect(placeOnDeploymentBoard(card({ blocked: true, sliceStage: 'proved' })).row).toBe('blocking');
  expect(placeOnDeploymentBoard(card({ dark: true, sliceStage: 'proved' })).row).toBe('dark');
  expect(placeOnDeploymentBoard(card({ stage: 'deployed', dark: true })).column).toBe('deployed');
});

test('can go is advice: the top two rows empty and everything through pre-production', () => {
  const through = placeOnDeploymentBoard(card({ sliceStage: 'proved' }));
  expect(deploymentCanGo([through, { column: 'deployed', row: 'proved-scope' }]).canGo).toBe(true);
  const blocked = placeOnDeploymentBoard(card({ blocked: true }));
  const said = deploymentCanGo([through, blocked]);
  expect(said.canGo).toBe(false);
  expect(said.words).toMatch(/^Not yet: 1 card blocks it/);
  expect(said.words).toMatch(/nothing is stopped/);
  expect(deploymentCanGo([]).canGo).toBe(false);
});
