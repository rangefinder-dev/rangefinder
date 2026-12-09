import { expect, test } from 'vitest';
import {
  type FlagStep,
  flagAdvice,
  flagStageMismatch,
  flagState,
  offersReleased,
  rungsFor,
} from './flags.js';

const step = (over: Partial<FlagStep> = {}): FlagStep => ({
  rung: 'testers',
  audience: null,
  at: '2026-11-20T10:00:00.000Z',
  by: 'Ana Lima',
  note: '',
  rehearsed: null,
  rehearsalNote: '',
  advice: [],
  reason: null,
  ...over,
});

test('the flag level decides the rungs', () => {
  expect(rungsFor('all-or-nothing')).toEqual(['off', 'everyone']);
  expect(rungsFor('targeted')).toEqual(['off', 'testers', 'everyone']);
  expect(rungsFor('gradual')).toEqual(['off', 'testers', 'group', 'everyone']);
});

test('where the flag stands is the last step recorded, and nothing when none is', () => {
  expect(flagState([])).toBeNull();
  expect(flagState([step(), step({ rung: 'everyone', at: '2026-11-21T10:00:00.000Z' })])?.rung).toBe(
    'everyone',
  );
});

test('stepping to everyone without a rehearsal is pointed out', () => {
  const advice = flagAdvice({
    level: 'targeted',
    steps: [step()],
    to: 'everyone',
    rehearsed: false,
    proved: 'proved',
    proveIn: 'production',
  });
  expect(advice).toHaveLength(1);
  expect(advice[0]).toMatch(/rehears/);
  expect(
    flagAdvice({
      level: 'targeted',
      steps: [step()],
      to: 'everyone',
      rehearsed: true,
      proved: 'proved',
      proveIn: 'production',
    }),
  ).toEqual([]);
});

test('stepping to everyone before the slice is proved where its level says is pointed out', () => {
  const advice = flagAdvice({
    level: 'all-or-nothing',
    steps: [],
    to: 'everyone',
    rehearsed: true,
    proved: 'not-proved',
    proveIn: 'pre-production',
  });
  expect(advice.join(' ')).toMatch(/evidence for the slice is not complete in pre-production/);
  // What cannot be known is said as that, not as a failure.
  expect(
    flagAdvice({
      level: 'all-or-nothing',
      steps: [],
      to: 'everyone',
      rehearsed: true,
      proved: 'n/a',
      proveIn: 'pre-production',
    }).join(' '),
  ).toMatch(/cannot be known/);
});

test('a step to testers or back to off draws no advice, and a rung the level lacks is said', () => {
  expect(
    flagAdvice({
      level: 'targeted',
      steps: [],
      to: 'testers',
      rehearsed: null,
      proved: 'not-proved',
      proveIn: 'production',
    }),
  ).toEqual([]);
  expect(
    flagAdvice({
      level: 'targeted',
      steps: [step({ rung: 'everyone' })],
      to: 'off',
      rehearsed: null,
      proved: 'not-proved',
      proveIn: 'production',
    }),
  ).toEqual([]);
  expect(
    flagAdvice({
      level: 'gradual',
      steps: [],
      to: 'group',
      rehearsed: false,
      proved: 'proved',
      proveIn: 'production',
    }).join(' '),
  ).toMatch(/rehears/);
  expect(
    flagAdvice({
      level: 'targeted',
      steps: [],
      to: 'everyone',
      rehearsed: true,
      proved: 'proved',
      proveIn: 'production',
    }).join(' '),
  ).toMatch(/skips/);
});

test('with no step recorded the advice says so, and does not call the flag off', () => {
  const advice = flagAdvice({
    level: 'targeted',
    steps: [],
    to: 'everyone',
    rehearsed: true,
    proved: 'proved',
    proveIn: 'production',
  });
  expect(advice.join(' ')).toMatch(/skips "on for testers": no flag step is recorded/);
  expect(advice.join(' ')).not.toMatch(/recorded as off/);
  const afterOff = flagAdvice({
    level: 'targeted',
    steps: [step({ rung: 'off' })],
    to: 'everyone',
    rehearsed: true,
    proved: 'proved',
    proveIn: 'production',
  });
  expect(afterOff.join(' ')).toMatch(/the flag is recorded as off/);
});

test('a closed slice is called Closed, and with no flag at all there is no ladder', () => {
  expect(flagStageMismatch('closed', step({ rung: 'testers' }))).toBe(
    'The stage is Closed, but the flag is recorded as on for testers.',
  );
  expect(flagStageMismatch('released', step({ rung: 'off' }))).toBe(
    'The stage is Released, but the flag is recorded as off.',
  );
  expect(rungsFor('none')).toEqual([]);
});

test('status against flag: on for everyone and not released, or released and not on for everyone', () => {
  expect(flagStageMismatch('in-testing', step({ rung: 'everyone' }))).toMatch(/on for everyone/);
  expect(flagStageMismatch('released', step({ rung: 'testers' }))).toMatch(/Released/);
  expect(flagStageMismatch('released', step({ rung: 'everyone' }))).toBeNull();
  expect(flagStageMismatch('closed', step({ rung: 'everyone' }))).toBeNull();
  expect(flagStageMismatch('in-testing', step())).toBeNull();
  // Nothing recorded is nothing known: no flag is guessed at.
  expect(flagStageMismatch('released', null)).toBeNull();
});

// C2: the move to Released is offered, never made.
test('the move to Released is offered when the flag is recorded on for everyone and the slice is not yet in Released, and at no other time', () => {
  expect(offersReleased('in-testing', { rung: 'everyone' })).toBe(true);
  expect(offersReleased('proved', { rung: 'everyone' })).toBe(true);
  expect(offersReleased('released', { rung: 'everyone' })).toBe(false);
  expect(offersReleased('closed', { rung: 'everyone' })).toBe(false);
  expect(offersReleased('in-testing', { rung: 'group' })).toBe(false);
  expect(offersReleased('in-testing', { rung: 'off' })).toBe(false);
  // Nothing is known of the flag: nothing is offered.
  expect(offersReleased('in-testing', null)).toBe(false);
});
