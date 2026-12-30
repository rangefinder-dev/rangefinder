import { fileURLToPath } from 'node:url';
import type { InMemoryTrackerWriter } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { LearnListSchema, LearnResponseSchema, type User } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';
import { closedStageMapped, DECISION_MARKER, EXPECTATION_MARKER } from './learn.js';
import { reviewCalendar } from './learn-diary.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_TYPE = { 'content-type': 'application/json' };
const NOW = new Date('2026-11-28T09:00:00.000Z');
const LINE = {
  expect: 'More claims are sent with a photo.',
  number: '30% of claims',
  measuredIn: 'Claims dashboard',
};

export function setup(
  options: { writes?: boolean; module?: boolean; config?: Record<string, unknown> } = {},
) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, ...(options.module === false ? {} : { release: true }) },
    ...(options.module === false ? {} : { release: { flagLevel: 'gradual' } }),
    ...(options.config ?? {}),
  });
  const deps: Deps = compose(config, {});
  // The sample data is dated from the real day: a test about what is released lately goes by it.
  let now = options.clock === 'real' ? new Date() : NOW;
  deps.clock = { now: () => now };
  if (options.writes === false) deps.trackerWriter = null;
  deps.identity = {
    identify: async ({ headers }): Promise<User | null> => {
      const who = headers['x-test-user'] ?? 'ana';
      return { id: who, name: who === 'ana' ? 'Ana Lima' : `Person ${who}`, email: `${who}@example.test` };
    },
  };
  const app = createApp(deps, {
    logError: () => undefined,
    releasePack: { keptMs: 0 },
    // Nothing a report reads is held between requests: a test changes what there is to read.
    reporting: { keptMs: 0 },
  });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    app.request(path, { method: 'POST', headers: { ...JSON_TYPE, ...headers }, body: JSON.stringify(body) });
  const learn = async (key = 'CLAIM-2') =>
    LearnResponseSchema.parse(await (await app.request(`/api/slices/${key}/learn`)).json());
  const notes = (key: string, marker: string) =>
    ((deps.trackerWriter as InMemoryTrackerWriter | null)?.notes(key) ?? []).filter(
      (note) => note.marker === marker,
    );
  return { deps, app, post, learn, notes, at: (when: string) => (now = new Date(when)) };
}
const EXPECT = '/api/slices/CLAIM-2/learn/expectation';

test('with the release module off there is no Learn: every address answers as one the app does not have', async () => {
  const { app, post } = setup({ module: false });
  expect((await app.request('/api/slices/CLAIM-2/learn')).status).toBe(404);
  expect((await post(EXPECT, { lines: [LINE], reviewOn: '2026-12-10' })).status).toBe(404);
  expect((await app.request('/api/learn?keys=CLAIM-2')).status).toBe(404);
});

test('a slice with no expectation says so', async () => {
  const { learn } = setup();
  const page = await learn();
  expect(page.expectation).toBeNull();
  expect(page.canWrite).toBe(true);
});

test("an expectation is one person's act: kept as a note of its own kind that reads on the ticket, named from their sign-in, with a line in the gate log", async () => {
  const { post, learn, notes, deps } = setup();
  const res = await post(EXPECT, { lines: [LINE], reviewOn: '2026-12-10' });
  expect(res.status).toBe(200);
  const page = LearnResponseSchema.parse(await res.json());
  expect(page.expectation).toMatchObject({
    lines: [LINE],
    reviewOn: '2026-12-10',
    by: 'Ana Lima',
    at: NOW.toISOString(),
    review: { state: 'to-come', days: 12 },
    earlier: [],
  });
  expect(await learn()).toEqual(page);
  const [note] = notes('CLAIM-2', EXPECTATION_MARKER);
  expect(note?.text.split('\n').slice(0, 3)).toEqual([
    'What we expect to see once CLAIM-2 is on for users, and when we will look: review on 2026-12-10.',
    '- More claims are sent with a photo. Number: 30% of claims. Measured in: Claims dashboard.',
    'Written by Ana Lima on 2026-11-28.',
  ]);
  expect((await readGateLog(deps, 'CLAIM-2'))[0]).toMatchObject({
    by: 'Ana Lima',
    what: 'Expectation written: 1 line, review on 2026-12-10',
  });
});

test('a review date that is not a real date is refused; one already past is allowed, and said', async () => {
  const { post } = setup();
  expect((await post(EXPECT, { lines: [LINE], reviewOn: '2026-02-30' })).status).toBe(400);
  expect((await post(EXPECT, { lines: [LINE], reviewOn: 'next week' })).status).toBe(400);
  const res = await post(EXPECT, { lines: [LINE], reviewOn: '2026-11-01' });
  expect(res.status).toBe(200);
  const page = LearnResponseSchema.parse(await res.json());
  expect(page.expectation?.review).toEqual({ state: 'passed', days: 27 });
  expect(page.notices).toContain('The review date, 2026-11-01, is already past: it was kept as written.');
});

test('writing another never deletes: the last five earlier versions are kept, newest first, and the one let go is said', async () => {
  const { post, learn, at } = setup();
  for (let n = 1; n <= 6; n += 1) {
    at(`2026-11-2${n}T09:00:00.000Z`);
    const res = await post(EXPECT, { lines: [{ expect: `Version ${n}` }], reviewOn: '2026-12-10' });
    expect(res.status).toBe(200);
  }
  expect((await learn()).expectation?.earlier.map((one) => one.lines[0]?.expect)).toEqual([
    'Version 5',
    'Version 4',
    'Version 3',
    'Version 2',
    'Version 1',
  ]);
  at('2026-11-27T09:00:00.000Z');
  const seventh = LearnResponseSchema.parse(
    await (await post(EXPECT, { lines: [{ expect: 'Version 7' }], reviewOn: '2026-12-10' })).json(),
  );
  expect(seventh.expectation?.earlier.map((one) => one.lines[0]?.expect)).toEqual([
    'Version 6',
    'Version 5',
    'Version 4',
    'Version 3',
    'Version 2',
  ]);
  expect(seventh.notices).toContain('The earliest of the earlier versions is no longer kept.');
});

test('a note that is damaged, or written by a newer version, is said to be so, shown as nothing and never written over', async () => {
  for (const text of [
    'Somebody typed over this.',
    `A newer one.\nRangefinder keeps this.\n${JSON.stringify({ version: 2, sliceKey: 'CLAIM-2', lines: [LINE], reviewOn: '2026-12-10', by: 'x', at: NOW.toISOString(), more: 1 })}`,
  ]) {
    const { post, learn, notes, deps } = setup();
    await deps.trackerWriter?.upsertNote('CLAIM-2', {
      marker: EXPECTATION_MARKER,
      text,
      actor: { id: 'x', name: 'X', email: 'x@example.test' },
    });
    const before = notes('CLAIM-2', EXPECTATION_MARKER)[0]?.text;
    const page = await learn();
    expect(page.expectation).toBeNull();
    expect(page.notices[0]).toContain('Rangefinder could not read');
    const res = await post(EXPECT, { lines: [LINE], reviewOn: '2026-12-10' });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('note_unreadable');
    expect(notes('CLAIM-2', EXPECTATION_MARKER)[0]?.text).toBe(before);
  }
});

test('with writing to the tracker off the expectation is read and cannot be kept; a write from another site, or not JSON, is refused', async () => {
  const off = setup({ writes: false });
  expect((await off.learn()).canWrite).toBe(false);
  const res = await off.post(EXPECT, { lines: [LINE], reviewOn: '2026-12-10' });
  expect(res.status).toBe(409);
  expect(((await res.json()) as { error: string }).error).toBe('writes_off');
  const on = setup();
  expect(
    (await on.post(EXPECT, { lines: [LINE], reviewOn: '2026-12-10' }, { 'sec-fetch-site': 'cross-site' }))
      .status,
  ).toBe(403);
  expect(
    (
      await on.app.request(EXPECT, {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: JSON.stringify({ lines: [LINE], reviewOn: '2026-12-10' }),
      })
    ).status,
  ).toBe(415);
  expect((await on.app.request('/api/slices/NOPE-1/learn')).status).toBe(404);
});

test('the expectations of several slices are read for a release page: only what is kept, bounded', async () => {
  const { post, app } = setup();
  await post(EXPECT, { lines: [LINE], reviewOn: '2026-12-10' });
  const list = LearnListSchema.parse(await (await app.request('/api/learn?keys=CLAIM-2,CLAIM-3')).json());
  expect(list.slices.map((one) => [one.key, one.expectation?.reviewOn ?? null])).toEqual([
    ['CLAIM-2', '2026-12-10'],
    ['CLAIM-3', null],
  ]);
  expect((await app.request('/api/learn')).status).toBe(400);
  expect((await app.request('/api/learn?keys=../x')).status).toBe(400);
  const many = Array.from({ length: 51 }, (_, n) => `CLAIM-${n + 1}`).join(',');
  expect((await app.request(`/api/learn?keys=${many}`)).status).toBe(400);
});

test('with moves off, the flag step still asks for the comment, records the step, and the gate log says what was answered', async () => {
  const { post, deps } = setup();
  const FLAG = '/api/slices/CLAIM-3/proof/flag';
  const step = { rung: 'group', audience: '10%', note: '', rehearsed: true, rehearsalNote: '', reason: null };
  const asked = await post(FLAG, step);
  expect(asked.status).toBe(409);
  const body = (await asked.json()) as { error: string; gates: Array<{ id: string }> };
  expect(body.error).toBe('comment_needed');
  expect(body.gates.map((gate) => gate.id)).toEqual(['expectation-before-on']);
  const done = await post(FLAG, {
    ...step,
    reason: 'The pilot group is waiting.',
    comment: 'We will write it on Monday.',
    gates: ['expectation-before-on'],
  });
  expect(done.status).toBe(200);
  expect((await readGateLog(deps, 'CLAIM-3')).map((entry) => entry.what)).toContainEqual(
    expect.stringMatching(
      /^Gate comment \[expectation-before-on\] on the flag step to on for a group: .* Comment: We will write it on Monday\./,
    ),
  );
});

const DECIDE = '/api/slices/CLAIM-2/learn/decision';
const expected = async (post: ReturnType<typeof setup>['post']) =>
  expect(
    (
      await post(EXPECT, {
        lines: [LINE, { expect: 'Fewer calls about claim status.' }],
        reviewOn: '2026-11-20',
      })
    ).status,
  ).toBe(200);

test("a Learn decision is one person's act: continue, change or stop, with why and what was seen against each expectation, named and dated", async () => {
  const { post, learn, notes, deps } = setup();
  await expected(post);
  expect((await learn()).decision).toEqual({ current: null, replaced: [] });
  const res = await post(DECIDE, {
    decision: 'change',
    why: 'People send photos, but most are refused as blurred.',
    seen: [
      { result: 'met', line: '34% in two weeks.' },
      { result: 'could-not-tell', line: 'The call log was not kept.' },
    ],
    followUp: 'CLAIM-31',
  });
  expect(res.status).toBe(200);
  const page = LearnResponseSchema.parse(await res.json());
  expect(page.decision.current).toEqual({
    decision: 'change',
    why: 'People send photos, but most are refused as blurred.',
    seen: [
      { ...LINE, result: 'met', line: '34% in two weeks.' },
      {
        expect: 'Fewer calls about claim status.',
        result: 'could-not-tell',
        line: 'The call log was not kept.',
      },
    ],
    followUp: 'CLAIM-31',
    by: 'Ana Lima',
    at: NOW.toISOString(),
  });
  expect(await learn()).toEqual(page);
  expect(notes('CLAIM-2', DECISION_MARKER)[0]?.text.split('\n').slice(0, 5)).toEqual([
    'Learn decision for CLAIM-2: change. Decided by Ana Lima on 2026-11-28.',
    'Why: People send photos, but most are refused as blurred.',
    '- Expected: More claims are sent with a photo. Number: 30% of claims. Measured in: Claims dashboard. Seen: met. 34% in two weeks.',
    '- Expected: Fewer calls about claim status. Seen: could not tell. The call log was not kept.',
    'Follow-up: CLAIM-31',
  ]);
  expect((await readGateLog(deps, 'CLAIM-2'))[0]).toMatchObject({
    by: 'Ana Lima',
    what: 'Learn decision: change. People send photos, but most are refused as blurred.',
  });
});

test('a decision is never edited: a later one replaces it, and the earlier is kept as it was made and shown as replaced', async () => {
  const { post, learn, at } = setup();
  await expected(post);
  const seen = [
    { result: 'not-met', line: 'No change.' },
    { result: 'not-met', line: 'No change.' },
  ];
  for (let n = 1; n <= 7; n += 1) {
    at(`2026-12-0${n}T09:00:00.000Z`);
    const res = await post(
      DECIDE,
      { decision: 'continue', why: `Decision ${n}`, seen },
      { 'x-test-user': n % 2 === 0 ? 'ben' : 'ana' },
    );
    expect(res.status).toBe(200);
    if (n === 7) {
      expect(LearnResponseSchema.parse(await res.json()).notices).toContain(
        'The earliest of the earlier decisions is no longer kept.',
      );
    }
  }
  const { decision } = await learn();
  expect([decision.current?.why, decision.current?.by, decision.current?.at]).toEqual([
    'Decision 7',
    'Ana Lima',
    '2026-12-07T09:00:00.000Z',
  ]);
  // The last five before it, newest first, each as it was made: by whom, and when.
  expect(decision.replaced.map((one) => [one.why, one.by, one.at.slice(0, 10)])).toEqual([
    ['Decision 6', 'Person ben', '2026-12-06'],
    ['Decision 5', 'Ana Lima', '2026-12-05'],
    ['Decision 4', 'Person ben', '2026-12-04'],
    ['Decision 3', 'Ana Lima', '2026-12-03'],
    ['Decision 2', 'Person ben', '2026-12-02'],
  ]);
});

test('what was seen is said against each expectation: a decision that leaves one out is refused; with no expectation the decision is still recorded, and says so', async () => {
  const { post, learn } = setup();
  const none = await post(DECIDE, {
    decision: 'stop',
    why: 'Nobody used it.',
    seen: [],
    flag: 'Turned off.',
  });
  expect(none.status).toBe(200);
  const page = LearnResponseSchema.parse(await none.json());
  expect(page.decision.current).toMatchObject({ decision: 'stop', seen: [], flag: 'Turned off.' });
  expect(page.notices).toContain(
    'No expectation was written down for this slice, so the decision says nothing of what was seen against one.',
  );
  await expected(post);
  const short = await post(DECIDE, {
    decision: 'continue',
    why: 'Fine.',
    seen: [{ result: 'met', line: 'Yes.' }],
  });
  expect(short.status).toBe(400);
  expect(((await short.json()) as { reason: string }).reason).toBe(
    'Say what was seen against each of the 2 expectations: met, not met or could not tell, with a line.',
  );
  expect((await learn()).decision.current?.decision).toBe('stop');
});

test('a decision note that cannot be read is never written over, and with writes off nothing is recorded', async () => {
  const { post, learn, notes, deps } = setup();
  await deps.trackerWriter?.upsertNote('CLAIM-2', {
    marker: DECISION_MARKER,
    text: 'Somebody typed over this.',
    actor: { id: 'x', name: 'X', email: 'x@example.test' },
  });
  expect((await learn()).notices.join(' ')).toContain('Rangefinder could not read');
  const res = await post(DECIDE, { decision: 'continue', why: 'Fine.', seen: [] });
  expect(res.status).toBe(409);
  expect(notes('CLAIM-2', DECISION_MARKER)[0]?.text).toBe('Somebody typed over this.');
  const off = setup({ writes: false });
  expect((await off.post(DECIDE, { decision: 'continue', why: 'Fine.', seen: [] })).status).toBe(409);
});

test('where the tracker has no Closed stage mapped the Learn section still works, and says so', async () => {
  expect(closedStageMapped({ kind: 'memory' })).toBe(true);
  expect(closedStageMapped({ kind: 'none' })).toBe(false);
  expect(closedStageMapped({ kind: 'jira', statusMap: { Done: 'released', Closed: 'closed' } })).toBe(true);
  expect(closedStageMapped({ kind: 'jira', statusMap: { Done: 'released' } })).toBe(false);
  expect(
    closedStageMapped({
      kind: 'jira',
      statusMap: { Done: 'released' },
      stageLabels: { closed: 'rf-closed' },
    }),
  ).toBe(true);
  const { learn, deps, post } = setup();
  expect((await learn()).closedMapped).toBe(true);
  // The same deployment, told that its tracker maps no Closed stage.
  (deps.config as { tracker: unknown }).tracker = { kind: 'jira', statusMap: { Done: 'released' } };
  expect((await learn()).closedMapped).toBe(false);
  expect((await post(DECIDE, { decision: 'continue', why: 'Fine.', seen: [] })).status).toBe(200);
});

const dayFrom = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const json = async (app: ReturnType<typeof setup>['app'], path: string) => {
  const res = await app.request(path);
  // biome-ignore lint/suspicious/noExplicitAny: a response body as it arrived; each test says what it expects of it
  return { status: res.status, body: (await res.json()) as any };
};
/** QUOTE-1 with a review date ten days past, QUOTE-6 with one to come: both released, team sales. */
async function releasedWorld(config: Record<string, unknown> = {}) {
  const world = setup({ clock: 'real', config });
  for (const [key, days] of [
    ['QUOTE-1', -10],
    ['QUOTE-6', 20],
  ] as const) {
    const res = await world.post(`/api/slices/${key}/learn/expectation`, {
      lines: [{ expect: `What ${key} should show.` }],
      reviewOn: dayFrom(days),
    });
    expect(res.status).toBe(200);
  }
  return world;
}

test('released and not decided: counted per team and split by the review date; a decision takes a slice out', async () => {
  const { app, post } = await releasedWorld();
  const first = await json(app, '/api/learn/undecided?team=sales');
  expect(first.status).toBe(200);
  expect(first.body.teams).toEqual([{ team: 'sales', notReached: 1, passed: 1, noDate: 0 }]);
  expect(first.body.passed).toEqual([
    { key: 'QUOTE-1', title: expect.any(String), team: 'sales', reviewOn: dayFrom(-10), days: 10 },
  ]);
  expect(first.body.notRead).toBe(0);
  // Never per person: the answer has no name in it, and no place for one.
  expect(JSON.stringify(first.body)).not.toMatch(/Ana Lima/);
  const decided = await post('/api/slices/QUOTE-1/learn/decision', {
    decision: 'continue',
    why: 'It did what we hoped.',
    seen: [{ result: 'met', line: 'Yes.' }],
  });
  expect(decided.status).toBe(200);
  const after = await json(app, '/api/learn/undecided?team=sales');
  expect(after.body.teams).toEqual([{ team: 'sales', notReached: 1, passed: 0, noDate: 0 }]);
  expect(after.body.passed).toEqual([]);
  expect((await json(setup({ module: false }).app, '/api/learn/undecided')).status).toBe(404);
});

test('the walk of the board lists the slices released and past their review date with no decision, oldest first; with the module off it says nothing', async () => {
  const { app } = await releasedWorld();
  const board = (await json(app, '/api/board?team=sales')).body;
  expect(board.learn.passed.map((one: { key: string }) => one.key)).toEqual(['QUOTE-1']);
  expect(board.learn.counts).toEqual({ notReached: 1, passed: 1, noDate: 0 });
  expect((await json(setup({ module: false }).app, '/api/board?team=sales')).body.learn).toBeUndefined();
});

test('the five-part report counts released and not decided for each week, and names nobody; the roadmap says nothing of it', async () => {
  const { app, post } = await releasedWorld({
    modules: { plan: false, review: true, boardSummary: true, release: true, reporting: true },
    reporting: { weeks: 6 },
  });
  // A period that reaches now: its last week is the one under way, counted as it stands.
  const REPORT = `/api/reporting/report?since=${dayFrom(-10)}`;
  const said = await json(app, REPORT);
  expect(said.status).toBe(200);
  expect(said.body.markdown ?? JSON.stringify(said.body)).toContain('Released');
  const counted = said.body.report.releasedNotDecided;
  expect(counted.weeks.length).toBeGreaterThanOrEqual(1);
  for (const week of counted.weeks) expect(Object.keys(week).sort()).toEqual(['count', 'week']);
  const before: number = counted.weeks.at(-1).count;
  expect(before).toBeGreaterThanOrEqual(2);
  expect(JSON.stringify(counted)).not.toMatch(/Ana Lima|QUOTE-/);
  await post('/api/slices/QUOTE-1/learn/decision', {
    decision: 'continue',
    why: 'Fine.',
    seen: [{ result: 'met', line: 'Yes.' }],
  });
  const after = (await json(app, REPORT)).body.report.releasedNotDecided;
  expect(after.weeks.at(-1).count).toBe(before - 1);
  const roadmap = await json(app, '/api/roadmap');
  expect(JSON.stringify(roadmap.body)).not.toMatch(/not decided|review date/i);
});

test('GET /api/learn/due: the slices whose review date is today or past with no decision, oldest first, each with its expectation', async () => {
  const { app, post } = await releasedWorld();
  const due = await json(app, '/api/learn/due?team=sales');
  expect(due.status).toBe(200);
  expect(due.body.due).toEqual([
    {
      key: 'QUOTE-1',
      title: expect.any(String),
      team: 'sales',
      reviewOn: dayFrom(-10),
      days: 10,
      lines: [{ expect: 'What QUOTE-1 should show.' }],
    },
  ]);
  expect(due.body.more).toBe(0);
  // Nobody is named: not who wrote the expectation, and not who is to look.
  expect(JSON.stringify(due.body)).not.toMatch(/Ana Lima/);
  await post('/api/slices/QUOTE-1/learn/decision', {
    decision: 'stop',
    why: 'Nobody used it.',
    seen: [{ result: 'not-met', line: 'No.' }],
    flag: 'Turned off.',
  });
  expect((await json(app, '/api/learn/due?team=sales')).body.due).toEqual([]);
  expect((await json(setup({ module: false }).app, '/api/learn/due')).status).toBe(404);
});

test('the review dates of a team as an .ics file: one all-day event for each slice, titled in plain words, with no ticket key unless asked and no person', async () => {
  const { app } = await releasedWorld();
  const res = await app.request('/api/learn/reviews.ics?team=sales');
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('text/calendar; charset=utf-8');
  expect(res.headers.get('content-disposition')).toBe('attachment; filename="review-dates.ics"');
  const text = await res.text();
  // Lines end as a calendar file's do, and none is longer than 75 octets.
  expect(text.endsWith('END:VCALENDAR\r\n')).toBe(true);
  const lines = text.split('\r\n');
  expect(text.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/);
  for (const line of lines) expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(75);
  expect(lines.slice(0, 3)).toEqual([
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Rangefinder//Learn review dates//EN',
  ]);
  const unfolded = text.replaceAll('\r\n ', '');
  expect(unfolded.match(/BEGIN:VEVENT/g)).toHaveLength(2);
  const compact = (day: string) => day.replaceAll('-', '');
  expect(unfolded).toContain(`DTSTART;VALUE=DATE:${compact(dayFrom(-10))}`);
  expect(unfolded).toContain(`DTEND;VALUE=DATE:${compact(dayFrom(-9))}`);
  expect(unfolded).toContain(`DTSTART;VALUE=DATE:${compact(dayFrom(20))}`);
  expect(unfolded).toMatch(/SUMMARY:Learn review: .+/);
  expect(unfolded).toContain(
    'DESCRIPTION:Look at what was expected\\, and decide: continue\\, change or stop.',
  );
  expect(unfolded).toContain('What QUOTE-1 should show.');
  // No ticket key (the expectation's own words aside), no person, no attendee, no alarm.
  expect(
    unfolded.replaceAll('What QUOTE-1 should show.', '').replaceAll('What QUOTE-6 should show.', ''),
  ).not.toMatch(/QUOTE-\d|Ana Lima|ATTENDEE|ORGANIZER|VALARM|mailto/);
  const withKeys = (await (await app.request('/api/learn/reviews.ics?team=sales&keys=1')).text()).replaceAll(
    '\r\n ',
    '',
  );
  expect(withKeys).toMatch(/SUMMARY:Learn review: QUOTE-1 /);
  expect((await app.request('/api/learn/reviews.ics?team=sales&keys=yes')).status).toBe(400);
  expect((await setup({ module: false }).app.request('/api/learn/reviews.ics')).status).toBe(404);
});

test('text from a ticket cannot start a line of its own in the calendar file', async () => {
  const text = reviewCalendar(
    [
      {
        key: 'CLAIM-1',
        title: 'A title; with, commas\\ and\r\nBEGIN:VALARM',
        reviewOn: '2026-12-10',
        writtenAt: '2026-11-20T09:00:00.000Z',
        lines: [{ expect: 'One\u2028END:VCALENDAR' }],
      },
    ],
    { now: new Date('2026-11-28T09:00:00.000Z'), keys: false, tracker: 'memory' },
  );
  const lines = text.replaceAll('\r\n ', '').split('\r\n');
  expect(lines.filter((line) => line.startsWith('BEGIN:'))).toEqual(['BEGIN:VCALENDAR', 'BEGIN:VEVENT']);
  expect(lines.filter((line) => line.startsWith('END:'))).toEqual(['END:VEVENT', 'END:VCALENDAR']);
  expect(lines).toContain('SUMMARY:Learn review: A title\\; with\\, commas\\\\ and BEGIN:VALARM');
  expect(lines).toContain('DTSTAMP:20261128T090000Z');
});

test('the flag-removal prompt: only once a decision is recorded and the flag is recorded on the ladder; the text is ready to copy, and nothing is created by itself', async () => {
  const { post, learn, deps } = setup();
  // CLAIM-3 has a step of its flag recorded in the sample data; CLAIM-2 has none.
  expect((await learn('CLAIM-3')).flagRemoval).toBeNull();
  const tasksBefore = (await deps.tracker.listTasks('CLAIM-3'))?.tasks.length ?? 0;
  const decided = await post('/api/slices/CLAIM-3/learn/decision', {
    decision: 'continue',
    why: 'It did what we expected.',
    seen: [],
  });
  const page = LearnResponseSchema.parse(await decided.json());
  expect(page.flagRemoval).toMatchObject({ rung: 'off', canCreate: true, task: null });
  expect(page.flagRemoval?.title).toBe('Remove the flag of CLAIM-3');
  expect(page.flagRemoval?.text).toContain(
    'Learn decision: continue, by Ana Lima on 2026-11-28. It did what we expected.',
  );
  expect(page.flagRemoval?.text).toContain('The flag is recorded as off.');
  // Never automatic: recording the decision raised no task.
  expect((await deps.tracker.listTasks('CLAIM-3'))?.tasks.length).toBe(tasksBefore);
  // No step of the flag recorded: nothing is known to remove, and nothing is prompted.
  await post(DECIDE, { decision: 'continue', why: 'Fine.', seen: [] });
  expect((await learn('CLAIM-2')).flagRemoval).toBeNull();
});

test("raising the flag-removal task is the person's explicit act: one task under the slice, a line in the gate log, and asking twice creates nothing twice", async () => {
  const { post, learn, deps } = setup();
  const RAISE = '/api/slices/CLAIM-3/learn/flag-removal-task';
  // Without a decision there is nothing to raise.
  expect((await post(RAISE, {})).status).toBe(409);
  await post('/api/slices/CLAIM-3/learn/decision', { decision: 'continue', why: 'It did.', seen: [] });
  const before = (await deps.tracker.listTasks('CLAIM-3'))?.tasks ?? [];
  const raised = await post(RAISE, {});
  expect(raised.status).toBe(200);
  const page = LearnResponseSchema.parse(await raised.json());
  const after = (await deps.tracker.listTasks('CLAIM-3'))?.tasks ?? [];
  expect(after).toHaveLength(before.length + 1);
  const made = after.find((task) => !before.some((old) => old.key === task.key));
  expect(made?.title).toBe('Remove the flag of CLAIM-3');
  expect(page.flagRemoval?.task).toBe(made?.key);
  expect((await readGateLog(deps, 'CLAIM-3'))[0]).toMatchObject({
    by: 'Ana Lima',
    what: `Flag-removal task raised: ${made?.key}`,
  });
  // The page says so from then on, and a second asking creates nothing.
  expect((await learn('CLAIM-3')).flagRemoval?.task).toBe(made?.key);
  expect((await post(RAISE, {})).status).toBe(200);
  expect((await deps.tracker.listTasks('CLAIM-3'))?.tasks).toHaveLength(before.length + 1);
  // From another site, or with a body that says anything, it is refused.
  expect((await post(RAISE, {}, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  expect((await post(RAISE, { title: 'Something else' })).status).toBe(400);
});

test('for a slice shown from several stories the flag-removal text is copy only: no task is created through Rangefinder', async () => {
  const base = loadConfig(DEMO);
  const { post, learn } = setup({
    config: { tracker: { ...base.tracker, groupedSlice: true } },
  });
  const flagged = await post('/api/slices/CLAIM-30/proof/flag', {
    rung: 'off',
    audience: null,
    note: '',
    rehearsed: null,
    rehearsalNote: '',
    reason: null,
  });
  expect(flagged.status).toBe(200);
  expect(
    (await post('/api/slices/CLAIM-30/learn/decision', { decision: 'continue', why: 'Fine.', seen: [] }))
      .status,
  ).toBe(200);
  expect((await learn('CLAIM-30')).flagRemoval).toMatchObject({ canCreate: false, task: null });
  const refused = await post('/api/slices/CLAIM-30/learn/flag-removal-task', {});
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as { error: string }).error).toBe('copy_only');
});

test('the sample data, to try Learn on: a released slice past its review date, one with a decision, and one with neither', async () => {
  const { app, learn } = setup({ clock: 'real' });
  const past = await learn('QUOTE-1');
  expect(past.expectation?.review.state).toBe('passed');
  expect(past.expectation?.lines.length).toBeGreaterThanOrEqual(1);
  expect(past.decision.current).toBeNull();
  const decided = await learn('QUOTE-7');
  expect(decided.expectation).not.toBeNull();
  expect(decided.decision.current).toMatchObject({ decision: 'continue' });
  expect(decided.decision.current?.seen).toHaveLength(decided.expectation?.lines.length ?? -1);
  const neither = await learn('QUOTE-6');
  expect([neither.expectation, neither.decision.current]).toEqual([null, null]);
  expect((await json(app, '/api/learn/undecided?team=sales')).body.teams).toEqual([
    { team: 'sales', notReached: 0, passed: 1, noDate: 1 },
  ]);
  expect(
    (await json(app, '/api/learn/due?team=sales')).body.due.map((one: { key: string }) => one.key),
  ).toEqual(['QUOTE-1']);
  // Every name in it is invented, and with the release module off none of it is there.
  const off = compose(RangefinderConfigSchema.parse(loadConfig(DEMO)), {});
  expect(await off.tracker.getNote('QUOTE-1', EXPECTATION_MARKER)).toBeNull();
});

// ---- the fix pass ----

test('with moves off the count of gate comments says what is so: no move makes one, and those made at flag steps are counted', async () => {
  const base = loadConfig(DEMO);
  const { post, app } = setup({
    config: { modules: { ...base.modules, release: true, reporting: true }, reporting: { weeks: 6 } },
  });
  const step = {
    rung: 'group',
    audience: '10%',
    note: '',
    rehearsed: true,
    rehearsalNote: '',
    reason: 'Go.',
  };
  expect(
    (
      await post('/api/slices/CLAIM-3/proof/flag', {
        ...step,
        comment: 'On Monday.',
        gates: ['expectation-before-on'],
      })
    ).status,
  ).toBe(200);
  const said = (await json(app, '/api/reporting/gates')).body;
  const total = said.weeks.reduce(
    (sum: number, week: { counts: Record<string, number> }) =>
      sum + (week.counts['expectation-before-on'] ?? 0),
    0,
  );
  expect(total).toBe(1);
  expect(said.notes.join(' ')).not.toContain('so no gate comment is made.');
  expect(said.notes).toContain(
    'Moving work from the boards is not switched on here, so no move makes a gate comment. The comments counted are those made when a flag step was recorded.',
  );
});

test('a review date is taken only for the years 2000 to 2100, and the refusal says so in plain words', async () => {
  const { post } = setup();
  for (const reviewOn of ['1999-12-31', '2101-01-01', '0001-01-01', '9999-12-31', '2026-02-30']) {
    const res = await post(EXPECT, { lines: [LINE], reviewOn });
    expect(res.status, reviewOn).toBe(400);
    expect(((await res.json()) as { reason?: string }).reason, reviewOn).toBe(
      'The review date must be a real date between the years 2000 and 2100, written YYYY-MM-DD.',
    );
  }
  expect((await post(EXPECT, { lines: [LINE], reviewOn: '2000-01-01' })).status).toBe(200);
  expect((await post(EXPECT, { lines: [LINE], reviewOn: '2100-12-31' })).status).toBe(200);
});

test('a decision keeps each expectation in full as it stood: its words, its number and where it is measured', async () => {
  const { post, learn, notes } = setup();
  await expected(post);
  const res = await post(DECIDE, {
    decision: 'continue',
    why: 'It did what we expected.',
    seen: [
      { result: 'met', line: '34% in two weeks.' },
      { result: 'met', line: 'Down by a third.' },
    ],
  });
  expect(res.status).toBe(200);
  expect((await learn()).decision.current?.seen).toEqual([
    { ...LINE, result: 'met', line: '34% in two weeks.' },
    { expect: 'Fewer calls about claim status.', result: 'met', line: 'Down by a third.' },
  ]);
  expect(notes('CLAIM-2', DECISION_MARKER)[0]?.text.split('\n')[2]).toBe(
    '- Expected: More claims are sent with a photo. Number: 30% of claims. Measured in: Claims dashboard. Seen: met. 34% in two weeks.',
  );
  // The expectation is rewritten afterwards: the decision still says what it was made against.
  await post(EXPECT, { lines: [{ expect: 'Something else.' }], reviewOn: '2026-12-20' });
  expect((await learn()).decision.current?.seen[0]).toMatchObject(LINE);
});

test('a decision over an expectation that cannot be read says so: never that none was written', async () => {
  const { post, deps } = setup();
  await deps.trackerWriter?.upsertNote('CLAIM-2', {
    marker: EXPECTATION_MARKER,
    text: 'Somebody typed over this.',
    actor: { id: 'x', name: 'X', email: 'x@example.test' },
  });
  const res = await post(DECIDE, { decision: 'continue', why: 'Fine.', seen: [] });
  expect(res.status).toBe(200);
  const { notices } = LearnResponseSchema.parse(await res.json());
  expect(notices.join(' ')).not.toContain('No expectation was written down');
  expect(notices).toContain(
    'The expectation on this slice could not be read, so the decision says nothing of what was seen against it.',
  );
  const tried = await post(DECIDE, {
    decision: 'continue',
    why: 'Fine.',
    seen: [{ result: 'met', line: 'Yes.' }],
  });
  expect(tried.status).toBe(400);
  expect(((await tried.json()) as { reason: string }).reason).toBe(
    'The expectation on this slice could not be read, so there is nothing to say what was seen against.',
  );
});

test('the due list says how many released slices could not be read, and the calendar file says it may be incomplete', async () => {
  const { app, deps } = await releasedWorld();
  await deps.trackerWriter?.upsertNote('QUOTE-6', {
    marker: EXPECTATION_MARKER,
    text: 'Somebody typed over this.',
    actor: { id: 'x', name: 'X', email: 'x@example.test' },
  });
  deps.tracker.forget?.();
  const due = (await json(app, '/api/learn/due?team=sales')).body;
  expect(due.unreadable).toBe(1);
  expect(due.notRead).toBe(0);
  const text = (await (await app.request('/api/learn/reviews.ics?team=sales')).text()).replaceAll(
    '\r\n ',
    '',
  );
  expect(text.split('\r\n')).toContain(
    'DESCRIPTION:Review dates for Learn decisions. This file may be incomplete: the notes of 1 slice could not be read.',
  );
});

test('the calendar file: an event keeps its identity when the review date changes, and carries what lets a calendar take the change', () => {
  const event = (reviewOn: string, writtenAt: string) => ({
    key: 'CLAIM-1',
    title: 'A slice',
    reviewOn,
    writtenAt,
    lines: [{ expect: 'Something.' }],
  });
  const made = (reviewOn: string, writtenAt: string, tracker = 'jira:https://example.atlassian.net:CLAIM') =>
    reviewCalendar([event(reviewOn, writtenAt)], { now: NOW, keys: false, tracker })
      .replaceAll('\r\n ', '')
      .split('\r\n');
  const field = (lines: string[], name: string) =>
    lines.find((line) => line.startsWith(`${name}:`))?.slice(name.length + 1);
  const first = made('2026-12-10', '2026-11-20T09:00:00.000Z');
  const moved = made('2026-12-17', '2026-11-27T09:30:00.000Z');
  expect(field(moved, 'UID')).toBe(field(first, 'UID'));
  expect(field(first, 'UID')).not.toContain('CLAIM-1');
  // Another tracker's CLAIM-1 is another event.
  expect(field(made('2026-12-10', '2026-11-20T09:00:00.000Z', 'memory'), 'UID')).not.toBe(
    field(first, 'UID'),
  );
  expect(field(first, 'LAST-MODIFIED')).toBe('20261120T090000Z');
  expect(field(moved, 'LAST-MODIFIED')).toBe('20261127T093000Z');
  expect(Number(field(moved, 'SEQUENCE'))).toBeGreaterThan(Number(field(first, 'SEQUENCE')));
  expect(field(first, 'SEQUENCE')).toMatch(/^\d{1,9}$/);
});

test('the calendar file never holds a date that is not one: such an event is left out, and the file says so', () => {
  const text = reviewCalendar(
    [
      { key: 'CLAIM-1', title: 'Good', reviewOn: '2026-12-10', writtenAt: NOW.toISOString(), lines: [] },
      { key: 'CLAIM-2', title: 'Bad', reviewOn: '2026-02-30', writtenAt: NOW.toISOString(), lines: [] },
      { key: 'CLAIM-3', title: 'Far', reviewOn: '9999-12-31', writtenAt: NOW.toISOString(), lines: [] },
      { key: 'CLAIM-4', title: 'Typed', reviewOn: '2026-12-1\r\nX', writtenAt: 'when', lines: [] },
    ],
    { now: NOW, keys: false, tracker: 'memory', leftOut: { notRead: 2 } },
  ).replaceAll('\r\n ', '');
  const lines = text.split('\r\n');
  expect(lines.filter((line) => line === 'BEGIN:VEVENT')).toHaveLength(1);
  for (const line of lines.filter((one) => /^(DTSTART|DTEND)/.test(one))) expect(line).toMatch(/:20\d{6}$/);
  expect(lines).toContain(
    'DESCRIPTION:Review dates for Learn decisions. This file may be incomplete: 2 slices were not looked at\\; 3 slices have a review date that is not a date between 2000 and 2100.',
  );
});

test('three people raising the flag-removal task at once make one task and one line in the gate log', async () => {
  const { post, deps } = setup();
  await post('/api/slices/CLAIM-3/learn/decision', { decision: 'continue', why: 'It did.', seen: [] });
  const before = (await deps.tracker.listTasks('CLAIM-3'))?.tasks.length ?? 0;
  const answers = await Promise.all(
    ['ana', 'ben', 'cat'].map((who) =>
      post('/api/slices/CLAIM-3/learn/flag-removal-task', {}, { 'x-test-user': who }),
    ),
  );
  expect(answers.map((res) => res.status)).toEqual([200, 200, 200]);
  expect((await deps.tracker.listTasks('CLAIM-3'))?.tasks).toHaveLength(before + 1);
  expect(
    (await readGateLog(deps, 'CLAIM-3')).filter((entry) =>
      entry.what.startsWith('Flag-removal task raised:'),
    ),
  ).toHaveLength(1);
});

test('GET /api/learn/mine: a person is reminded of the reviews due for expectations they wrote, and of no one else, with nobody named', async () => {
  const { app } = await releasedWorld();
  const as = async (who: string, path = '/api/learn/mine') => {
    const res = await app.request(path, { headers: { 'x-test-user': who } });
    // biome-ignore lint/suspicious/noExplicitAny: a response body as it arrived
    return { status: res.status, body: (await res.json()) as any };
  };
  const mine = await as('ana');
  expect(mine.status).toBe(200);
  expect(mine.body.due.map((one: { key: string }) => one.key)).toEqual(['QUOTE-1']);
  expect(mine.body.due[0]).toMatchObject({ reviewOn: dayFrom(-10), days: 10 });
  expect(JSON.stringify(mine.body)).not.toMatch(/Ana Lima/);
  // Someone who wrote none has nothing: the team's list is not theirs.
  expect((await as('ben')).body.due).toEqual([]);
  expect((await as('ben', '/api/learn/due?team=sales')).body.due).toHaveLength(1);
  // The Upstream page's one call says which of the list are the asker's, and nothing else of who.
  expect((await as('ana', '/api/learn/released?team=sales')).body.mine).toEqual(['QUOTE-1']);
  expect((await as('ben', '/api/learn/released?team=sales')).body.mine).toEqual([]);
  expect(JSON.stringify((await as('ana', '/api/learn/released?team=sales')).body.due)).not.toMatch(/Ana/);
});

test('a reminder goes when the decision is made, and with the module off there is none; nothing is sent or written', async () => {
  const { app, post, deps } = await releasedWorld();
  const before = (deps.trackerWriter as InMemoryTrackerWriter).notes('QUOTE-1').length;
  const res = await post('/api/slices/QUOTE-1/learn/decision', {
    decision: 'continue',
    why: 'Fine.',
    seen: [{ result: 'met', line: 'Yes.' }],
  });
  expect(res.status).toBe(200);
  const mine = await (await app.request('/api/learn/mine')).json();
  expect((mine as { due: unknown[] }).due).toEqual([]);
  // Reading reminders wrote nothing more than the decision itself did.
  expect((deps.trackerWriter as InMemoryTrackerWriter).notes('QUOTE-1').length).toBe(before + 1);
  expect((await setup({ module: false }).app.request('/api/learn/mine')).status).toBe(404);
});
