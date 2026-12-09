import { expect, test } from 'vitest';
import { type AdoptionInput, adoptionItems } from './adoption.js';

const WELL: AdoptionInput = {
  provedStatuses: ['Proved'],
  categories: new Map([['Proved', 'done']]),
  slices: [{ owningTeam: 'claims' }, { owningTeam: 'billing' }],
  darkMarker: 'dark',
  buildSignal: 'configured',
  unsetLimits: [],
  testersMissing: null,
};
const byId = (input: AdoptionInput) =>
  Object.fromEntries(adoptionItems(input).map((item) => [item.id, item]));

test('a setup that has everything says so for each, and asks for no fix', () => {
  const items = adoptionItems(WELL);
  expect(items.map((item) => [item.id, item.state])).toEqual([
    ['done-category', 'ok'],
    ['owning-team', 'ok'],
    ['dark-marker', 'ok'],
    ['build-signal', 'ok'],
    ['column-limits', 'ok'],
  ]);
  expect(items.every((item) => item.fix === null)).toBe(true);
});

test('a last team stage whose statuses are not in Jira done category is pointed out, with what to change', () => {
  const found = byId({ ...WELL, categories: new Map([['Proved', 'indeterminate']]) })['done-category'];
  expect(found?.state).toBe('to-fix');
  expect(found?.line).toContain('Proved');
  expect(found?.fix).toMatch(/done category/);
});

test('no status mapped to the last team stage is pointed out, and a tracker that cannot say is not guessed at', () => {
  expect(byId({ ...WELL, provedStatuses: [] })['done-category']?.state).toBe('to-fix');
  expect(byId({ ...WELL, categories: null })['done-category']?.state).toBe('unknown');
  expect(byId({ ...WELL, provedStatuses: null })['done-category']?.state).toBe('unknown');
});

test('the share of tickets with no owning-team value is given as a count and a share, never per person', () => {
  const found = byId({
    ...WELL,
    slices: [{ owningTeam: 'claims' }, { owningTeam: null }, { owningTeam: undefined }, { owningTeam: 'x' }],
  })['owning-team'];
  expect(found?.state).toBe('to-fix');
  expect(found?.line).toContain('2 of 4');
  expect(found?.line).toContain('50%');
  expect(byId({ ...WELL, slices: null })['owning-team']?.state).toBe('unknown');
  expect(byId({ ...WELL, slices: [] })['owning-team']?.state).toBe('unknown');
});

test('a dark marker, a build signal and a limit on each team column are each asked for when missing', () => {
  const found = byId({
    ...WELL,
    darkMarker: null,
    buildSignal: 'not',
    unsetLimits: ['in-review', 'handover'],
  });
  expect(found['dark-marker']?.state).toBe('to-fix');
  expect(found['build-signal']?.state).toBe('to-fix');
  expect(found['column-limits']?.state).toBe('to-fix');
  expect(found['column-limits']?.line).toContain('In review');
  expect(found['column-limits']?.line).toContain('Handover');
  expect(byId({ ...WELL, buildSignal: 'unknown' })['build-signal']?.state).toBe('unknown');
});

test('a tester per team is checked only where the tracker states it', () => {
  expect(adoptionItems(WELL).some((item) => item.id === 'tester')).toBe(false);
  const found = byId({ ...WELL, testersMissing: ['claims'] }).tester;
  expect(found?.state).toBe('to-fix');
  expect(found?.line).toContain('claims');
  expect(byId({ ...WELL, testersMissing: [] }).tester?.state).toBe('ok');
});

test('a default team says why the share with no owning team is not known, and a build signal says only what is known', () => {
  const found = byId({ ...WELL, slices: null, oneTeam: true });
  expect(found['owning-team']?.state).toBe('unknown');
  expect(found['owning-team']?.line).toContain('a default team is set');
  expect(byId(WELL)['build-signal']?.line).toContain(
    'Whether the host reports checks on it is not known here',
  );
});
