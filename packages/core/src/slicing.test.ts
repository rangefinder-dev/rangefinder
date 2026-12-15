import { expect, test } from 'vitest';
import { FORECAST_SEED, FORECAST_TRIALS, mulberry32 } from './flow.js';
import { roadmapFeatureSized } from './roadmap.js';
import {
  DEFAULT_SLICE_NAME_FORM,
  isSliceNameForm,
  namedByNumber,
  sliceNameFollows,
  sliceNamesWords,
  slicesNamedOff,
} from './slice-names.js';
import {
  DismissedSuggestionsNoteSchema,
  DismissedSuggestionsRequestSchema,
  dismissedSuggestionsNoteLines,
  FundNoteSchema,
  FundRequestSchema,
  fundNoteLines,
  MAX_DISMISSED_NAME,
  neededByAgainstForecast,
  normaliseSuggestionName,
  RoughCountNoteSchema,
  RoughCountRequestSchema,
  roughCountNoteLines,
  roughCountSaid,
  roughSizedWords,
  roughSizing,
  roughWeeks,
  SliceCardNoteSchema,
  SliceCardRequestSchema,
  sliceCardMarks,
  sliceCardNoteLines,
} from './slicing.js';

const ok = (value: unknown) => SliceCardRequestSchema.safeParse(value).success;

/** The form the book used to ask for, kept as a team's own template: the matcher is held to it as before. */
const OLD_FORM = '{feature}, slice {n}: {outcome}';

test('a slice card holds a tier with a why, a needed-by point, a size and what was deferred, each optional', () => {
  expect(ok({})).toBe(true);
  expect(ok({ tier: 'must-have', tierWhy: 'The pilot cannot start without it.' })).toBe(true);
  expect(ok({ tier: 'fast-follow' })).toBe(true);
  expect(ok({ tier: 'nice-to-have', size: 'small' })).toBe(true);
  expect(ok({ size: 'too-big', deferred: [{ what: 'Photos over 10 MB', to: 'CLAIM-9' }] })).toBe(true);
  expect(ok({ deferred: [{ what: 'Bulk upload', to: 'a later slice, not yet raised' }] })).toBe(true);
  expect(ok({ tier: 'should-have' })).toBe(false);
  expect(ok({ size: 'large' })).toBe(false);
  expect(ok({ owner: 'Ana' })).toBe(false);
});

test('a must-have with no why is kept all the same: the why is asked for and never blocks', () => {
  expect(ok({ tier: 'must-have' })).toBe(true);
});

test('a why that is given must have a character that can be seen, and belongs to a tier', () => {
  expect(ok({ tier: 'must-have', tierWhy: '​​' })).toBe(false);
  expect(ok({ tier: 'must-have', tierWhy: '   ' })).toBe(false);
  expect(ok({ tierWhy: 'A why with no tier.' })).toBe(false);
});

test('a needed-by point is a name and a real date in a year from 2000 to 2100', () => {
  expect(ok({ neededBy: { name: 'Pilot start', date: '2027-03-01' } })).toBe(true);
  for (const date of ['2027-02-30', '1999-12-31', '2101-01-01', '1 March', ''])
    expect(ok({ neededBy: { name: 'Pilot start', date } }), date).toBe(false);
  expect(ok({ neededBy: { name: '  ', date: '2027-03-01' } })).toBe(false);
  expect(ok({ neededBy: { date: '2027-03-01' } })).toBe(false);
});

const note = SliceCardNoteSchema.parse({
  version: 1,
  sliceKey: 'CLAIM-2',
  tier: 'must-have',
  tierWhy: 'The pilot cannot start without it.',
  neededBy: { name: 'Pilot start', date: '2027-03-01' },
  size: 'too-big',
  deferred: [{ what: 'Photos over 10 MB', to: 'CLAIM-9' }],
  by: 'Ana Lima',
  at: '2026-11-28T09:00:00.000Z',
  earlier: [{ tier: 'fast-follow', by: 'Tom Okafor', at: '2026-11-20T09:00:00.000Z' }],
});

test('the note reads on the ticket in plain words, earlier versions included', () => {
  const words = sliceCardNoteLines(note);
  expect(words.summary).toBe(
    'Slice card for CLAIM-2: must have (The pilot cannot start without it.). Needed by 2027-03-01 for Pilot start. Size: too big.',
  );
  expect(words.more).toEqual([
    '- Deferred: Photos over 10 MB. Went to: CLAIM-9.',
    'Written by Ana Lima on 2026-11-28.',
    'Earlier versions, newest first:',
    '- 2026-11-20, Tom Okafor: fast follow.',
  ]);
  expect(`${words.summary}${words.more.join('')}`).not.toContain('—');
});

test('a must-have with no why says "no reason given" on the ticket and on the card', () => {
  const bare = SliceCardNoteSchema.parse({
    version: 1,
    sliceKey: 'CLAIM-2',
    tier: 'must-have',
    by: 'Ana Lima',
    at: '2026-11-28T09:00:00.000Z',
  });
  expect(sliceCardNoteLines(bare).summary).toBe('Slice card for CLAIM-2: must have (no reason given).');
  expect(sliceCardMarks(bare)).toEqual(['Must have: no reason given']);
});

test('a card shows the tier and the needed-by point as quiet marks, and the size only when it is too big', () => {
  expect(sliceCardMarks(note)).toEqual([
    'Must have: The pilot cannot start without it.',
    'Needed by 1 Mar 2027: Pilot start',
    'Too big: slice it again',
  ]);
  expect(sliceCardMarks({ tier: 'nice-to-have', size: 'medium' })).toEqual(['Nice to have']);
  expect(sliceCardMarks({ size: 'small' })).toEqual([]);
});

test('a needed-by date is held against the whole forecast: late before the likely date, at risk between likely and safely, and nothing to say on or after the safe date', () => {
  const pilot = { name: 'Pilot start', date: '2027-03-01' };
  const today = '2027-01-10';
  const against = (likelyBy: string | null, safelyBy: string | null) =>
    neededByAgainstForecast(pilot, { likelyBy, safelyBy }, today);
  expect(against('2027-03-14', '2027-03-28')).toEqual({
    state: 'late',
    words: 'late: needed by 1 Mar for Pilot start; likely by 14 Mar',
  });
  expect(against('2027-02-21', '2027-03-14')).toEqual({
    state: 'at-risk',
    words: 'at risk: needed by 1 Mar for Pilot start; likely by 21 Feb, safely by 14 Mar',
  });
  // Needed on the likely day itself: not before it, but not safe either.
  expect(against('2027-03-01', '2027-03-14')?.state).toBe('at-risk');
  expect(against('2027-02-21', null)).toEqual({
    state: 'at-risk',
    words: 'at risk: needed by 1 Mar for Pilot start; likely by 21 Feb, with no safe date within two years',
  });
  // On or after the day 85 in a hundred trials had it out: nothing is said.
  expect(against('2027-02-14', '2027-03-01')).toBeNull();
  expect(against('2027-02-14', '2027-02-21')).toBeNull();
  // Across a year's end every date carries its year.
  expect(
    neededByAgainstForecast(
      { name: 'Renewal season', date: '2026-12-20' },
      { likelyBy: '2027-01-09', safelyBy: '2027-01-16' },
      '2026-11-29',
    )?.words,
  ).toBe('late: needed by 20 Dec 2026 for Renewal season; likely by 9 Jan 2027');
});

test('a needed-by date already past says so; with no forecast it says the date and that it cannot be compared; whose forecast it is can be said', () => {
  const pilot = { name: 'Pilot start', date: '2027-03-01' };
  expect(
    neededByAgainstForecast(pilot, { likelyBy: '2027-03-14', safelyBy: '2027-03-28' }, '2027-03-02'),
  ).toEqual({
    state: 'passed',
    words: 'needed by 1 Mar for Pilot start, which has passed; likely by 14 Mar',
  });
  expect(neededByAgainstForecast(pilot, null, '2027-03-02')).toEqual({
    state: 'passed',
    words: 'needed by 1 Mar for Pilot start, which has passed',
  });
  // Needed today is not past.
  expect(neededByAgainstForecast(pilot, null, '2027-03-01')?.state).toBe('not-compared');
  for (const none of [null, undefined, { likelyBy: null, safelyBy: null }]) {
    expect(neededByAgainstForecast(pilot, none, '2027-01-10')).toEqual({
      state: 'not-compared',
      words: 'needed by 1 Mar for Pilot start; there is no forecast to compare it with',
    });
  }
  expect(
    neededByAgainstForecast(pilot, { likelyBy: '2027-03-14', safelyBy: '2027-03-28' }, '2027-01-10', 'claims')
      ?.words,
  ).toBe('late: needed by 1 Mar for Pilot start; likely by 14 Mar (the claims team’s forecast)');
});

// --- the rough count of slices of a feature, and the range of weeks it gives ---

test('a rough count is a number or a range of slices, low no more than high', () => {
  const ok = (value: unknown) => RoughCountRequestSchema.safeParse(value).success;
  expect(ok({ low: 4, high: 7 })).toBe(true);
  expect(ok({ low: 5, high: 5 })).toBe(true);
  expect(ok({ low: 7, high: 4 })).toBe(false);
  expect(ok({ low: 0, high: 3 })).toBe(false);
  expect(ok({ low: 2.5, high: 3 })).toBe(false);
  expect(ok({ low: 1, high: 201 })).toBe(false);
  expect(roughCountSaid({ low: 4, high: 7 })).toBe('roughly 4 to 7 slices');
  expect(roughCountSaid({ low: 5, high: 5 })).toBe('roughly 5 slices');
  expect(roughCountSaid({ low: 1, high: 1 })).toBe('roughly 1 slice');
});

test('the note reads on the feature’s ticket, with who and when and the earlier values', () => {
  const words = roughCountNoteLines(
    RoughCountNoteSchema.parse({
      version: 1,
      featureKey: 'CLAIM-100',
      low: 4,
      high: 7,
      by: 'Ana Lima',
      at: '2026-11-28T09:00:00.000Z',
      earlier: [{ low: 3, high: 3, by: 'Tom Okafor', at: '2026-11-20T09:00:00.000Z' }],
    }),
  );
  expect(words.summary).toBe('Rough count for CLAIM-100, from a rough slicing: roughly 4 to 7 slices.');
  expect(words.more).toEqual([
    'Written by Ana Lima on 2026-11-28.',
    'Earlier values, newest first:',
    '- 2026-11-20, Tom Okafor: roughly 3 slices.',
  ]);
});

test('the weeks a rough count would take: with a steady rate of one slice a week it is exactly the count', () => {
  // Every week of the history released one slice, so every trial releases one a week: n slices
  // take n weeks in every trial, at 50% and at 85% alike.
  const made = roughWeeks({ weekly: [1, 1, 1, 1, 1, 1], low: 4, high: 7 });
  expect(made).toEqual({ why: null, weeks: { low: 4, high: 7 } });
  // Two a week: 4 slices take 2 weeks, and 7 take 4 (the fourth week brings the seventh).
  expect(roughWeeks({ weekly: [2, 2, 2, 2, 2, 2], low: 4, high: 7 }).weeks).toEqual({ low: 2, high: 4 });
  // A single number is a range of one count: its 50% and its 85% figure.
  expect(roughWeeks({ weekly: [1, 1, 1, 1, 1, 1], low: 5, high: 5 }).weeks).toEqual({ low: 5, high: 5 });
});

test('the low end is the 50% figure for the low count and the high end the 85% figure for the high count, by the forecast’s own method and seed', () => {
  const weekly = [0, 1, 0, 2, 1, 0, 3, 1];
  const made = roughWeeks({ weekly, low: 4, high: 7 });
  // Played by hand, the same way: each trial draws weeks of the history at random until the
  // count is reached; the answer is the week by which that share of the trials had reached it.
  const random = mulberry32(FORECAST_SEED);
  const reached: Array<[number, number]> = [];
  for (let trial = 0; trial < FORECAST_TRIALS; trial += 1) {
    let done = 0;
    let week = 0;
    let atLow = Number.POSITIVE_INFINITY;
    while (done < 7 && week < 104) {
      week += 1;
      done += weekly[Math.floor(random() * weekly.length)] as number;
      if (done >= 4 && atLow === Number.POSITIVE_INFINITY) atLow = week;
    }
    reached.push([atLow, done >= 7 ? week : Number.POSITIVE_INFINITY]);
  }
  const at = (values: number[], share: number) =>
    [...values].sort((a, b) => a - b)[Math.ceil(share * values.length) - 1];
  expect(made.weeks).toEqual({
    low: at(
      reached.map(([low]) => low),
      0.5,
    ),
    high: at(
      reached.map(([, high]) => high),
      0.85,
    ),
  });
  expect(made.weeks?.low).toBeLessThan(made.weeks?.high ?? 0);
  // The same history gives the same answer.
  expect(roughWeeks({ weekly, low: 4, high: 7 })).toEqual(made);
});

test('with too little history, or nothing released in it, there are no weeks and it says why in Reporting’s words', () => {
  expect(roughWeeks({ weekly: [1, 1, 1], low: 4, high: 7 })).toEqual({
    why: '3 whole weeks of history, and at least 6 are needed for a forecast.',
    weeks: null,
  });
  expect(roughWeeks({ weekly: [0, 0, 0, 0, 0, 0], low: 4, high: 7 }).why).toBe(
    'nothing was released in the 6 whole weeks of history, so there is no rate to forecast from.',
  );
  // So slow that 85 in a hundred trials do not get there within two years: no figure is made up.
  const slow = roughWeeks({ weekly: [1, ...Array.from({ length: 51 }, () => 0)], low: 150, high: 200 });
  expect(slow.weeks).toBeNull();
  expect(slow.why).toBe('more than 104 weeks away at the recent rate.');
});

test('a feature in Later says its rough count, and weeks only with whose rate they are at: a range of weeks of work, never a date', () => {
  expect(
    roughSizedWords({ rough: { low: 4, high: 7 }, weeks: { low: 6, high: 14 }, weeksTeam: 'claims' }),
  ).toBe(
    'roughly 4 to 7 slices, 6 to 14 weeks at the claims team’s recent rate if it did nothing else (50% for 4 slices, 85% for 7)',
  );
  // Weeks with nobody's rate to name are not said: on the page of every team they would be read as one team's.
  expect(roughSizedWords({ rough: { low: 4, high: 7 }, weeks: { low: 6, high: 14 } })).toBe(
    'roughly 4 to 7 slices',
  );
  expect(roughSizedWords({ rough: { low: 4, high: 7 } })).toBe('roughly 4 to 7 slices');
  expect(roughSizedWords({})).toBeNull();
  expect(
    roadmapFeatureSized({
      slices: 2,
      othersReleased: false,
      rough: { low: 4, high: 7 },
      noWeeks: 'several-teams',
    }),
  ).toBe('2 slices so far; roughly 4 to 7 slices; its slices belong to several teams, so no weeks are shown');
});

// --- the name form ---

test('a slice name template: the book’s old form still reads, as a team’s own, and the default holds no template', () => {
  const follows = (title: string) => sliceNameFollows(title, OLD_FORM);
  expect(DEFAULT_SLICE_NAME_FORM).toBe('{outcome}');
  expect(follows('Make a claim, slice 2: claim with a photo of the receipt')).toBe(true);
  expect(follows('Make a claim, Slice 12: Track it')).toBe(true);
  expect(follows('Claim with a photo of the receipt')).toBe(false);
  expect(follows('Make a claim, slice two: claim with a photo')).toBe(false);
  expect(follows('Make a claim, slice 2:')).toBe(false);
  expect(follows(', slice 2: outcome')).toBe(false);
  expect(follows('Make a claim slice 2 outcome')).toBe(false);
});

test('the default template gives what the pattern it replaces gave, on titles where the first place the words fit is not the one that works', () => {
  const old = /^.+, slice [0-9]+: .+$/iu;
  for (const title of [
    'Tips, slice of life, slice 2: read one',
    'A, slice 1: b, slice 2: c',
    'A, slice 1x: b, slice 22: c',
    'A, slice : b',
    'A, slice 12: ',
    'A, slice 12:  ',
    ' , slice 1: x',
    'a, slice 1: , slice 2: ',
    'Make a claim, slice 3',
    ', slice 1: , slice 2: x',
    'x, SLICE 007: y',
    'x, slice 1:y',
    'x,slice 1: y',
  ]) {
    expect(sliceNameFollows(title, OLD_FORM), title).toBe(old.test(title.trim()));
  }
});

test('a platform prefix is taken off first, so "[iOS] Feature, slice 1: outcome" follows the form', () => {
  const platforms = [
    { platform: 'ios', prefixes: ['[iOS]'] },
    { platform: 'android', prefixes: ['[And] -'] },
  ];
  expect(sliceNameFollows('[iOS] Make a claim, slice 2: with a photo', OLD_FORM, platforms)).toBe(true);
  expect(sliceNameFollows('[And] - Make a claim, slice 2: with a photo', OLD_FORM, platforms)).toBe(true);
  expect(sliceNameFollows('[iOS] Status polling', OLD_FORM, platforms)).toBe(false);
  // With no platforms configured the prefix is part of the title, and still reads as a feature name.
  expect(sliceNameFollows('[Web] Make a claim, slice 2: with a photo', OLD_FORM)).toBe(true);
});

test('the form is a template a team may set: literal text and the placeholders {feature}, {n} and {outcome}', () => {
  expect(sliceNameFollows('CLAIMS / 3 / Track it', '{feature} / {n} / {outcome}')).toBe(true);
  expect(sliceNameFollows('Make a claim, slice 2: x', '{feature} / {n} / {outcome}')).toBe(false);
  expect(sliceNameFollows('S12 Track it', 'S{n} {outcome}')).toBe(true);
  expect(sliceNameFollows('S Track it', 'S{n} {outcome}')).toBe(false);
  // Characters that mean something in a pattern are only ever text in a template.
  expect(sliceNameFollows('(a+)+ 3: x', '(a+)+ {n}: {outcome}')).toBe(true);
  expect(sliceNameFollows('aaaa 3: x', '(a+)+ {n}: {outcome}')).toBe(false);
  for (const ok of [OLD_FORM, '{feature} / {n} / {outcome}', '{outcome}', 'S{n} {outcome}'])
    expect(isSliceNameForm(ok), ok).toBe(true);
  for (const bad of [
    '',
    'no placeholder at all',
    '{feature}{outcome}',
    '{feature} {n}{outcome}',
    '{feature}, slice {number}: {outcome}',
    '{feature}, slice {n}: {outcome} {outcome}',
    '{feature}, slice {n: {outcome}',
    'a } b {outcome}',
    `${'x'.repeat(200)}{outcome}`,
    '{feature}\n{outcome}',
  ])
    expect(isSliceNameForm(bad), bad).toBe(false);
});

test('a title is matched in time that grows with its length and no faster: the title that hung a pattern, and one of 10,000 characters', () => {
  const timed = (title: string, form: string): { follows: boolean; ms: number } => {
    const from = performance.now();
    const follows = sliceNameFollows(title, form);
    return { follows, ms: performance.now() - from };
  };
  // The review's case: an ordinary 44-character title that took a pattern six seconds.
  const ordinary = 'Claim for one item with a photo of a receipt';
  expect(ordinary).toHaveLength(44);
  const one = timed(ordinary, OLD_FORM);
  expect(one.follows).toBe(false);
  expect(one.ms).toBeLessThan(50);
  // Ten thousand characters that nearly fit, over and over, and do not at the end.
  const long = `${'word, slice 1x: '.repeat(625)}`.slice(0, 10_000);
  expect(long).toHaveLength(10_000);
  const two = timed(long, OLD_FORM);
  expect(two.follows).toBe(false);
  expect(two.ms).toBeLessThan(200);
  const fits = timed(`${'a, slice 1x: '.repeat(700)}, slice 9: done`, OLD_FORM);
  expect(fits.follows).toBe(true);
  expect(fits.ms).toBeLessThan(200);
  const digits = timed(`x, slice ${'1'.repeat(9_980)}: y`, OLD_FORM);
  expect(digits.follows).toBe(true);
  expect(digits.ms).toBeLessThan(200);
});

test('which slices are not named in the form: only slices that have not gone out, never a spike or enabling work; ten are named and the rest counted', () => {
  const slice = (key: string, title: string, more: Record<string, unknown> = {}) => ({
    key,
    title,
    stage: 'in-build' as const,
    ...more,
  });
  const off = slicesNamedOff(
    [
      slice('A-1', 'Make a claim, slice 1: by phone'),
      slice('A-2', 'Status polling'),
      slice('A-3', 'Released without the form', { stage: 'released' }),
      slice('A-4', 'Try the new queue', { kind: 'spike' }),
      ...Array.from({ length: 12 }, (_, n) => slice(`B-${n + 1}`, `Loose title ${n + 1}`)),
    ],
    { form: OLD_FORM },
  );
  expect(off?.count).toBe(13);
  expect(off?.slices.map((one) => one.key)).toEqual([
    'A-2',
    ...Array.from({ length: 9 }, (_, n) => `B-${n + 1}`),
  ]);
  expect(off?.more).toBe(3);
  // A team that set the old form keeps it, and it is said as they wrote it.
  expect(off?.form).toBe(OLD_FORM);
  expect(off?.by).toBeUndefined();
  expect(slicesNamedOff([slice('A-2', 'Status polling')], { form: null })).toBeNull();
  // A team's own template is said as it is written.
  expect(slicesNamedOff([slice('A-2', 'x')], { form: '{feature} / {outcome}' })?.form).toBe(
    '{feature} / {outcome}',
  );
  expect(sliceNamesWords({ form: 'Feature, slice N: outcome', count: 3, slices: [], more: 0 })).toBe(
    '3 slices are not named in the form "Feature, slice N: outcome".',
  );
  expect(sliceNamesWords({ form: 'Feature, slice N: outcome', count: 1, slices: [], more: 0 })).toBe(
    '1 slice is not named in the form "Feature, slice N: outcome".',
  );
});

test('by default a slice is named for what the user can do: one named by number is pointed out, and no template is held to', () => {
  expect(DEFAULT_SLICE_NAME_FORM).toBe('{outcome}');
  expect(isSliceNameForm(DEFAULT_SLICE_NAME_FORM)).toBe(true);
  for (const title of [
    'Make a claim, slice 1: by phone',
    'Claims, Slice 12: photo',
    'slice 3',
    'Claim for one item (slice #4)',
    'Renew, slice 2 of 5',
    '[iOS] Make a claim, slice 2: with a photo',
  ]) {
    expect(namedByNumber(title, [{ platform: 'ios', prefixes: ['[iOS]'] }]), title).toBe(true);
  }
  for (const title of [
    'Claim for one item',
    'See the status of a claim',
    'Slicer 3 is for cheese',
    'Cut a slice of cake',
    'Reslice 3 times',
    'Slice',
    '',
  ]) {
    expect(namedByNumber(title), title).toBe(false);
  }
  const slice = (key: string, title: string, more: Record<string, unknown> = {}) => ({
    key,
    title,
    stage: 'in-build' as const,
    ...more,
  });
  const said = slicesNamedOff(
    [
      slice('A-1', 'Make a claim, slice 1: by phone'),
      slice('A-2', 'Claim for one item'),
      slice('A-3', 'Slice 4: released', { stage: 'released' }),
      slice('A-4', 'Spike, slice 2', { kind: 'spike' }),
    ],
    { form: DEFAULT_SLICE_NAME_FORM },
  );
  expect(said).toMatchObject({ by: 'number', count: 1, slices: [{ key: 'A-1' }], more: 0 });
  expect(sliceNamesWords(said as NonNullable<typeof said>)).toBe(
    '1 slice is may be named by number. The book names a slice for what the user can do, such as "Claim for one item".',
  );
  expect(sliceNamesWords({ ...(said as NonNullable<typeof said>), count: 3 })).toBe(
    '3 slices are may be named by number. The book names a slice for what the user can do, such as "Claim for one item".',
  );
  // Nothing is said when none is named by number.
  expect(slicesNamedOff([slice('A-2', 'Claim for one item')], { form: DEFAULT_SLICE_NAME_FORM })?.count).toBe(
    0,
  );
});

test('a very long title is read in time that grows with its length alone', () => {
  const from = performance.now();
  expect(namedByNumber(`${'slice '.repeat(5_000)}x`)).toBe(false);
  expect(namedByNumber(`${'slice  '.repeat(100)}9`)).toBe(true);
  expect(performance.now() - from).toBeLessThan(200);
});

// --- fund notes on a feature ---

test('a fund note is the funded range in free text, assumptions and stop conditions as lines; no money figure is asked for or read', () => {
  const ok = (value: unknown) => FundRequestSchema.safeParse(value).success;
  expect(ok({ range: '8 to 14 weeks of one team', assumptions: [], stopConditions: [] })).toBe(true);
  expect(
    ok({
      range: 'Between a quarter and half a year, one team',
      assumptions: ['The pilot starts in March.'],
      stopConditions: ['Fewer than 1 in 10 quotes are bought online after the first slice.'],
    }),
  ).toBe(true);
  expect(ok({ range: '  ', assumptions: [], stopConditions: [] })).toBe(false);
  expect(ok({ range: 'x', assumptions: ['​'], stopConditions: [] })).toBe(false);
  expect(ok({ range: 'x', assumptions: Array.from({ length: 11 }, () => 'a'), stopConditions: [] })).toBe(
    false,
  );
  expect(ok({ range: 'x', assumptions: [], stopConditions: [], amount: 100000 })).toBe(false);
});

test('the fund note reads on the feature’s ticket, with who and when and the earlier versions', () => {
  const words = fundNoteLines(
    FundNoteSchema.parse({
      version: 1,
      featureKey: 'CLAIM-100',
      range: '8 to 14 weeks of one team',
      assumptions: ['The pilot starts in March.'],
      stopConditions: ['Fewer than 1 in 10 claims use it after the second slice.'],
      by: 'Ana Lima',
      at: '2026-11-28T09:00:00.000Z',
      earlier: [
        {
          range: '6 to 10 weeks of one team',
          assumptions: [],
          stopConditions: [],
          by: 'Tom Okafor',
          at: '2026-10-01T09:00:00.000Z',
        },
      ],
    }),
  );
  expect(words.summary).toBe('Funding of CLAIM-100: funded as a range, 8 to 14 weeks of one team.');
  expect(words.more).toEqual([
    'Assumptions:',
    '- The pilot starts in March.',
    'Stop conditions:',
    '- Fewer than 1 in 10 claims use it after the second slice.',
    'Read these again at each Learn checkpoint.',
    'Written by Ana Lima on 2026-11-28.',
    'Earlier versions, newest first:',
    '- 2026-10-01, Tom Okafor: 6 to 10 weeks of one team (0 assumptions, 0 stop conditions).',
  ]);
});

// --- fix pass: never one number as a forecast; a rough count below what exists; weeks for what is still to do ---

test('a forecast is never one number: where the 50% and the 85% figure are the same week it says "about", keeps both percentages, and says the history is too even to give a range', () => {
  expect(
    roughSizedWords({ rough: { low: 5, high: 5 }, weeks: { low: 5, high: 5 }, weeksTeam: 'claims' }),
  ).toBe(
    'roughly 5 slices, about 5 weeks at the claims team’s recent rate if it did nothing else (the 50% and the 85% figure for 5 slices are the same week: the history is too even to give a range)',
  );
  expect(
    roughSizedWords({ rough: { low: 1, high: 2 }, weeks: { low: 1, high: 1 }, weeksTeam: 'claims' }),
  ).toBe(
    'roughly 1 to 2 slices, about 1 week at the claims team’s recent rate if it did nothing else (the 50% figure for 1 slice and the 85% figure for 2 are the same week: the history is too even to give a range)',
  );
  // A single count that does give a range keeps both percentages too.
  expect(
    roughSizedWords({ rough: { low: 5, high: 5 }, weeks: { low: 4, high: 7 }, weeksTeam: 'claims' }),
  ).toBe(
    'roughly 5 slices, 4 to 7 weeks at the claims team’s recent rate if it did nothing else (50% and 85% for 5 slices)',
  );
});

test('a rough count is held against the slices that exist: fewer is pointed out and the larger is used; what is released is taken off what is still to do', () => {
  // Nothing exists yet: the rough count is the size, and all of it is still to do.
  expect(roughSizing({ low: 4, high: 7 }, { open: 0, released: 0 })).toEqual({});
  // Two exist and none is out: within the count, nothing to say.
  expect(roughSizing({ low: 4, high: 7 }, { open: 2, released: 0 })).toEqual({});
  // Two of them are already out: 2 to 5 are still to do.
  expect(roughSizing({ low: 4, high: 7 }, { open: 1, released: 2 })).toEqual({ toDo: { low: 2, high: 5 } });
  // Six exist and the rough count says one: pointed out, and sized from six.
  expect(roughSizing({ low: 1, high: 1 }, { open: 6, released: 0 })).toEqual({
    existing: 6,
    toDo: { low: 6, high: 6 },
  });
  // Six exist, two of them out, and the count says three to five: four are still to do.
  expect(roughSizing({ low: 3, high: 5 }, { open: 4, released: 2 })).toEqual({
    existing: 6,
    toDo: { low: 4, high: 4 },
  });
  // More exist than the low end, fewer than the high: the low end is lifted, and nothing is pointed out.
  expect(roughSizing({ low: 3, high: 8 }, { open: 5, released: 0 })).toEqual({ toDo: { low: 5, high: 8 } });
});

test('the words say what the weeks are for: the slices still to do, never those released; and that a rough count is below what exists', () => {
  expect(
    roughSizedWords({
      rough: { low: 4, high: 7 },
      toDo: { low: 2, high: 5 },
      weeks: { low: 3, high: 8 },
      weeksTeam: 'claims',
    }),
  ).toBe(
    'roughly 4 to 7 slices; the 2 to 5 slices still to do, not counting those released: 3 to 8 weeks at the claims team’s recent rate if it did nothing else (50% for 2 slices, 85% for 5)',
  );
  expect(
    roughSizedWords({
      rough: { low: 1, high: 1 },
      existing: 6,
      toDo: { low: 6, high: 6 },
      weeks: { low: 6, high: 9 },
      weeksTeam: 'claims',
    }),
  ).toBe(
    'roughly 1 slice, which is fewer than the 6 slices that exist, so it is sized from 6; the 6 slices still to do, not counting those released: 6 to 9 weeks at the claims team’s recent rate if it did nothing else (50% and 85% for 6 slices)',
  );
  // With no weeks to give, what is pointed out is still pointed out.
  expect(roughSizedWords({ rough: { low: 1, high: 1 }, existing: 6, toDo: { low: 6, high: 6 } })).toBe(
    'roughly 1 slice, which is fewer than the 6 slices that exist, so it is sized from 6; 6 slices still to do',
  );
  expect(roughSizedWords({ rough: { low: 4, high: 7 }, toDo: { low: 2, high: 5 } })).toBe(
    'roughly 4 to 7 slices; 2 to 5 slices still to do',
  );
});

test('with everything that exists released and the rough count met, nothing is said to be still to do: the count has been passed and no size is shown', () => {
  // Three to five were guessed, six are out and none is open: not "1 slice still to do".
  expect(roughSizing({ low: 3, high: 5 }, { open: 0, released: 6 })).toEqual({ passed: 6 });
  expect(roughSizing({ low: 3, high: 5 }, { open: 0, released: 5 })).toEqual({ passed: 5 });
  // One is still open: that one is still to do, as before.
  expect(roughSizing({ low: 3, high: 5 }, { open: 1, released: 6 })).toEqual({
    existing: 7,
    toDo: { low: 1, high: 1 },
  });
  expect(roughSizedWords({ rough: { low: 3, high: 5 }, passed: 6 })).toBe(
    'roughly 3 to 5 slices; the rough count has been passed: 6 slices are released and none is open, so no size is shown',
  );
  expect(roughSizedWords({ rough: { low: 3, high: 5 }, passed: 5 })).toBe(
    'roughly 3 to 5 slices; the rough count has been reached: 5 slices are released and none is open, so no size is shown',
  );
  // Weeks are never said of a count that has been passed, whatever was handed in.
  expect(
    roughSizedWords({
      rough: { low: 1, high: 1 },
      passed: 2,
      weeks: { low: 1, high: 2 },
      weeksTeam: 'claims',
    }),
  ).not.toMatch(/week|still to do/);
});

test('a suggestion’s name is matched by letter case, spacing and punctuation, and a name with nothing to see is empty', () => {
  expect(normaliseSuggestionName('  Show the TOTAL!  ')).toBe('show the total');
  expect(normaliseSuggestionName('show   the\ttotal')).toBe('show the total');
  expect(normaliseSuggestionName('Show the total — at checkout')).toBe('show the total at checkout');
  expect(normaliseSuggestionName('!!! ---')).toBe('');
  expect(normaliseSuggestionName('x'.repeat(200))).toHaveLength(MAX_DISMISSED_NAME);
  // Once normalised, a name stays as it is.
  const once = normaliseSuggestionName('Pay: by Card (Visa/Mastercard)');
  expect(normaliseSuggestionName(once)).toBe(once);
});

test('a dismissal asks for names to dismiss or restore, at least one, each with something to see', () => {
  const ok = DismissedSuggestionsRequestSchema.parse({ dismiss: ['Show the total'] });
  expect(ok).toEqual({ dismiss: ['Show the total'], restore: [] });
  expect(DismissedSuggestionsRequestSchema.safeParse({}).success).toBe(false);
  expect(DismissedSuggestionsRequestSchema.safeParse({ dismiss: ['???'] }).success).toBe(false);
  expect(DismissedSuggestionsRequestSchema.safeParse({ dismiss: ['a'], by: 'x' }).success).toBe(false);
  expect(DismissedSuggestionsRequestSchema.safeParse({ restore: ['a'] }).success).toBe(true);
});

test('the dismissed note reads back strictly, and says in plain words what it holds', () => {
  const note = {
    version: 1,
    featureKey: 'F-1',
    names: ['show the total'],
    by: 'Ana Lima',
    at: '2026-11-28T09:00:00.000Z',
  };
  expect(DismissedSuggestionsNoteSchema.parse(note)).toEqual(note);
  expect(DismissedSuggestionsNoteSchema.safeParse({ ...note, names: ['Not Normalised'] }).success).toBe(
    false,
  );
  expect(DismissedSuggestionsNoteSchema.safeParse({ ...note, version: 2 }).success).toBe(false);
  expect(DismissedSuggestionsNoteSchema.safeParse({ ...note, extra: 1 }).success).toBe(false);
  const lines = dismissedSuggestionsNoteLines({
    ...note,
    earlier: [{ names: [], by: 'Bo', at: '2026-11-27T09:00:00.000Z' }],
  });
  expect(lines.summary).toBe('Suggested slices of F-1 that a person dismissed: 1.');
  expect(lines.more).toContain('- show the total');
  expect(lines.more).toContain('- 2026-11-27, Bo: 0 names.');
});
