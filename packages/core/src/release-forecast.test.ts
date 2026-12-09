import { expect, test } from 'vitest';
import { neededByOfSlice, releaseForecast, SMALL_SAMPLE_PROVED } from './release-forecast.js';

const NOW = new Date('2026-11-23T00:00:00.000Z');
/** Ten whole weeks of two proved slices a week: a steady team. */
const steady = Array.from({ length: 10 }, () => 2);

test('a slice takes its needed-by from its release', () => {
  expect(
    neededByOfSlice({
      card: null,
      release: { release: 'REL-1', name: 'Claims pilot', date: '2027-03-01' },
    }),
  ).toEqual({
    effective: { name: 'Claims pilot', date: '2027-03-01', source: 'release' },
    exception: null,
  });
});

test('with no release value the slice card is used, as before', () => {
  expect(neededByOfSlice({ card: { name: 'Pilot start', date: '2027-02-01' }, release: null })).toEqual({
    effective: { name: 'Pilot start', date: '2027-02-01', source: 'card' },
    exception: null,
  });
  expect(neededByOfSlice({ card: null, release: null })).toEqual({ effective: null, exception: null });
});

test('a card needed-by earlier than the release is shown as an exception, advice only; the release value is used', () => {
  const read = neededByOfSlice({
    card: { name: 'Pilot start', date: '2027-02-01' },
    release: { release: 'REL-1', name: 'Claims pilot', date: '2027-03-01' },
  });
  expect(read.effective).toEqual({ name: 'Claims pilot', date: '2027-03-01', source: 'release' });
  expect(read.exception).toBe(
    'Earlier than its release: the slice card says needed by 2027-02-01 for Pilot start, and the release Claims pilot is needed by 2027-03-01. The release’s date is the one used; this is for people to settle.',
  );
});

test('a card needed-by that is not earlier than the release is no exception', () => {
  const read = neededByOfSlice({
    card: { name: 'Pilot start', date: '2027-04-01' },
    release: { release: 'REL-1', name: 'Claims pilot', date: '2027-03-01' },
  });
  expect(read.exception).toBeNull();
  expect(read.effective?.source).toBe('release');
});

test('the forecast counts the slices not yet proved against the pooled weekly rate of the teams that own them', () => {
  const made = releaseForecast({
    releaseName: 'Claims pilot',
    neededBy: '2027-03-01',
    slices: [
      { stage: 'proved', team: 'claims' },
      { stage: 'in-build', team: 'claims' },
      { stage: 'planning', team: 'sales' },
    ],
    weekly: [
      { team: 'claims', weeks: steady },
      { team: 'sales', weeks: steady },
    ],
    now: NOW,
  });
  expect(made.remaining).toBe(2);
  expect(made.total).toBe(3);
  expect(made.whose).toEqual(['claims', 'sales']);
  // Pooled: 4 a week, so two more slices are due within the first coming week.
  expect(made.range).toEqual({ likelyBy: '2026-12-06', safelyBy: '2026-12-06' });
  expect(made.provedInWindow).toBe(40);
  expect(made.smallSample).toBe(false);
  expect(made.words).toBe(
    'Forecast from the pooled weekly proved rate of the claims and sales teams (40 slices proved in 10 weeks) to prove the last 2 of 3 slices: by 6 Dec (both dates fall in the same week).',
  );
  // Needed on 1 Mar: nothing to point out.
  expect(made.against).toBeNull();
  expect(made.question).toBeNull();
});

test('a release with every slice proved has nothing left to forecast and says so', () => {
  const made = releaseForecast({
    releaseName: 'Claims pilot',
    neededBy: '2027-03-01',
    slices: [
      { stage: 'proved', team: 'claims' },
      { stage: 'deployed', team: 'claims' },
    ],
    weekly: [{ team: 'claims', weeks: steady }],
    now: NOW,
  });
  expect(made.remaining).toBe(0);
  expect(made.range).toBeNull();
  expect(made.words).toBe('Every slice of this release (2) is proved: there is nothing left to forecast.');
});

test('few slices proved says small sample', () => {
  const made = releaseForecast({
    releaseName: 'R',
    neededBy: null,
    slices: [{ stage: 'in-build', team: 'claims' }],
    weekly: [{ team: 'claims', weeks: [0, 0, 1, 0, 1, 0, 0, 1] }],
    now: NOW,
  });
  expect(made.provedInWindow).toBe(3);
  expect(made.provedInWindow).toBeLessThan(SMALL_SAMPLE_PROVED);
  expect(made.smallSample).toBe(true);
  expect(made.words).toMatch(/small sample/);
  expect(made.words).toMatch(/3 slices proved in 8 weeks/);
});

test('late, at risk and passed use the existing wording, and name options as a question for the sponsor', () => {
  const base = {
    releaseName: 'Claims pilot',
    slices: [{ stage: 'in-build' as const, team: 'claims' }],
    weekly: [{ team: 'claims', weeks: steady }],
    now: NOW,
  };
  const late = releaseForecast({ ...base, neededBy: '2026-11-24' });
  expect(late.against?.state).toBe('late');
  expect(late.against?.words).toBe('late: needed by 24 Nov for Claims pilot; likely by 6 Dec');
  expect(late.question).toBe(
    'Is it worth moving the date, taking something out of this release, or putting more capacity on it? That is for the sponsor to decide; nothing here moves or decides it.',
  );
  const passed = releaseForecast({ ...base, neededBy: '2026-11-01' });
  expect(passed.against?.state).toBe('passed');
  expect(passed.question).not.toBeNull();
});

test('no needed-by date means nothing to compare and no question', () => {
  const made = releaseForecast({
    releaseName: 'R',
    neededBy: null,
    slices: [{ stage: 'in-build', team: 'claims' }],
    weekly: [{ team: 'claims', weeks: steady }],
    now: NOW,
  });
  expect(made.against).toBeNull();
  expect(made.question).toBeNull();
  expect(made.range).not.toBeNull();
});

test('no forecast says why, and with a needed-by the comparison says there is nothing to compare it with', () => {
  const made = releaseForecast({
    releaseName: 'Claims pilot',
    neededBy: '2027-03-01',
    slices: [{ stage: 'in-build', team: 'claims' }],
    weekly: [{ team: 'claims', weeks: [1, 1] }],
    now: NOW,
  });
  expect(made.range).toBeNull();
  expect(made.words).toMatch(/^No forecast: .*at least 6 are needed/);
  expect(made.against?.state).toBe('not-compared');
});

test('a slice with no owning team has no rate to count against: said, and the rest still forecast', () => {
  const made = releaseForecast({
    releaseName: 'R',
    neededBy: null,
    slices: [
      { stage: 'in-build', team: 'claims' },
      { stage: 'in-build', team: null },
    ],
    weekly: [{ team: 'claims', weeks: steady }],
    now: NOW,
  });
  expect(made.unowned).toBe(1);
  expect(made.words).toMatch(/1 slice has no owning team: no rate is counted for it/);
});

test('teams whose weekly series differ in length are pooled from the latest week back', () => {
  const made = releaseForecast({
    releaseName: 'R',
    neededBy: null,
    slices: [
      { stage: 'in-build', team: 'a' },
      { stage: 'in-build', team: 'b' },
    ],
    weekly: [
      { team: 'a', weeks: [1, 1, 1, 1, 1, 1, 1] },
      { team: 'b', weeks: [0, 0, 0, 0, 0, 1] },
    ],
    now: NOW,
  });
  expect(made.provedInWindow).toBe(7 + 1);
  expect(made.weeksOfHistory).toBe(7);
});
