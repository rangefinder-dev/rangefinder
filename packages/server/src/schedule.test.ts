import { fileURLToPath } from 'node:url';
import type { InMemoryTracker } from '@rangefinder-dev/adapter-memory';
import { compose, composeLive, type Deps, loadConfig, settingSchemas } from '@rangefinder-dev/compose';
import { NotifierCardSchema, type NotifierMessage, PortUnavailableError } from '@rangefinder-dev/ports';
import { newKey, openMemoryStore, readKey } from '@rangefinder-dev/store';
import { describe, expect, test } from 'vitest';
import { buildBoard } from './board.js';
import { boardMessage, nextRun, startSchedule } from './schedule.js';

const weekdays = ['mon', 'tue', 'wed', 'thu', 'fri'] as const;
const all = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const melbourne = { at: '08:45', days: [...weekdays], timeZone: 'Australia/Melbourne' };
const newYork = { at: '08:45', days: [...weekdays], timeZone: 'America/New_York' };
const next = (iso: string, spec: Parameters<typeof nextRun>[1]) => nextRun(new Date(iso), spec).toISOString();

describe('when the next run is', () => {
  test('later the same day, in the zone asked for', () => {
    // Monday 23 November 2026, 07:00 in Melbourne (UTC+11).
    expect(next('2026-11-22T20:00:00Z', melbourne)).toBe('2026-11-22T21:45:00.000Z');
  });

  test('the next day once the time has come, never the same minute again', () => {
    expect(next('2026-11-22T21:45:00Z', melbourne)).toBe('2026-11-23T21:45:00.000Z');
    expect(next('2026-11-22T21:44:59Z', melbourne)).toBe('2026-11-22T21:45:00.000Z');
  });

  test('Monday, after Friday', () => {
    // Friday 27 November 2026, 09:00 in Melbourne.
    expect(next('2026-11-26T22:00:00Z', melbourne)).toBe('2026-11-29T21:45:00.000Z');
  });

  test('at the same clock time on both sides of a daylight saving change', () => {
    // New York moves its clocks forward on Sunday 8 March 2026.
    expect(next('2026-03-06T00:00:00Z', newYork)).toBe('2026-03-06T13:45:00.000Z');
    expect(next('2026-03-07T00:00:00Z', newYork)).toBe('2026-03-09T12:45:00.000Z');
  });

  test('once on a day whose clock time does not exist, and once on a day it happens twice', () => {
    const early = { at: '02:30', days: [...all], timeZone: 'America/New_York' };
    // 02:30 does not exist on 8 March: it still runs once that day, then at 02:30 the day after.
    const gap = nextRun(new Date('2026-03-08T05:00:00Z'), early);
    expect(gap.toISOString().slice(0, 10)).toBe('2026-03-08');
    expect(nextRun(gap, early).toISOString()).toBe('2026-03-09T06:30:00.000Z');
    // 01:30 happens twice on 1 November: it runs once.
    const twice = { ...early, at: '01:30' };
    const first = nextRun(new Date('2026-11-01T04:00:00Z'), twice);
    expect(first.toISOString().slice(0, 10)).toBe('2026-11-01');
    expect(nextRun(first, twice).toISOString().slice(0, 10)).toBe('2026-11-02');
  });

  test('where the clocks change at midnight, the run still falls on the day asked for', () => {
    // Havana and Santiago skip from midnight to one o'clock: 00:00 on that Sunday does not exist.
    const dayIn = (instant: Date, timeZone: string) =>
      new Intl.DateTimeFormat('en-CA', {
        timeZone,
        weekday: 'short',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(instant);
    for (const [timeZone, at, after] of [
      ['America/Havana', '00:00', '2026-03-05T12:00:00Z'],
      ['America/Havana', '00:30', '2026-03-05T12:00:00Z'],
      ['America/Santiago', '00:00', '2026-09-03T12:00:00Z'],
    ] as const) {
      const sundays = { at, days: ['sun' as const], timeZone };
      const first = nextRun(new Date(after), sundays);
      expect(dayIn(first, timeZone)).toMatch(/^Sun/);
      // And with every day chosen, each day gets exactly one.
      const daily = { at, days: [...all], timeZone };
      const seen = new Set<string>();
      let cursor = new Date(after);
      for (let i = 0; i < 6; i += 1) {
        cursor = nextRun(cursor, daily);
        const day = dayIn(cursor, timeZone);
        expect(seen.has(day)).toBe(false);
        seen.add(day);
      }
    }
  });

  test('a day with no days chosen never comes: that is refused, not looped on', () => {
    expect(() => nextRun(new Date(), { ...melbourne, days: [] })).toThrow();
  });
});

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
/** These cases are of the task view (`board.countBy: task`), the optional one: the five older columns are what the message lists. */
const taskView = <T extends { board: object }>(config: T): T => ({
  ...config,
  // The limits the book once suggested, set by the team: honoured as they were.
  board: { ...config.board, countBy: 'task', limits: { ready: 6, 'in-build': 4, 'in-testing': 3 } },
});

/** A clock and timers the test moves by hand. */
function world(startIso: string) {
  let now = new Date(startIso).getTime();
  let timers: Array<{ at: number; fn: () => void }> = [];
  const sent: NotifierMessage[] = [];
  const logged: string[] = [];
  const deps: Deps = compose(taskView(loadConfig(DEMO)));
  deps.clock = { now: () => new Date(now) };
  deps.notifier = { send: async (message) => void sent.push(message) };
  deps.config = { ...deps.config, schedule: { boardSummary: melbourne } };
  const options = {
    log: (line: string) => void logged.push(line),
    setTimer: (fn: () => void, ms: number) => {
      const timer = { at: now + ms, fn };
      timers.push(timer);
      return () => {
        timers = timers.filter((t) => t !== timer);
      };
    },
  };
  /** Moves time forward, running each timer as its moment comes and letting its work finish. */
  async function advanceTo(iso: string) {
    const until = new Date(iso).getTime();
    for (;;) {
      const due = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers = timers.filter((t) => t !== due);
      now = Math.max(now, due.at);
      due.fn();
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
      await new Promise((resolve) => setImmediate(resolve));
    }
    now = until;
  }
  const jump = (iso: string) => {
    now = new Date(iso).getTime();
  };
  return { deps, sent, logged, options, advanceTo, jump, timers: () => timers };
}

describe('the schedule', () => {
  test('does nothing when no schedule is configured', () => {
    const w = world('2026-11-22T20:00:00Z');
    w.deps.config = { ...w.deps.config, schedule: {} };
    expect(startSchedule(w.deps, w.options)).toBeNull();
    expect(w.timers()).toEqual([]);
  });

  test('posts the summary at the time, once, and again the next working day', async () => {
    const w = world('2026-11-22T20:00:00Z');
    startSchedule(w.deps, w.options);
    await w.advanceTo('2026-11-22T21:44:00Z');
    expect(w.sent).toEqual([]);
    await w.advanceTo('2026-11-22T21:46:00Z');
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]?.text).toContain('Walk the board');
    await w.advanceTo('2026-11-23T21:44:00Z');
    expect(w.sent).toHaveLength(1);
    await w.advanceTo('2026-11-23T21:46:00Z');
    expect(w.sent).toHaveLength(2);
  });

  test('never waits on one long timer: it wakes at least hourly and checks the clock', async () => {
    const w = world('2026-11-20T22:00:00Z'); // Saturday morning in Melbourne
    startSchedule(w.deps, w.options);
    expect(w.timers()[0]?.at).toBeLessThanOrEqual(new Date('2026-11-20T23:00:00Z').getTime());
    await w.advanceTo('2026-11-22T21:46:00Z');
    expect(w.sent).toHaveLength(1);
  });

  test('a failure is logged without the address, and the next day still runs', async () => {
    const w = world('2026-11-22T20:00:00Z');
    let fail = true;
    w.deps.notifier = {
      send: async (message) => {
        if (fail) throw new Error('https://hooks.example/secret-address refused');
        w.sent.push(message);
      },
    };
    startSchedule(w.deps, w.options);
    await w.advanceTo('2026-11-22T21:46:00Z');
    expect(w.sent).toEqual([]);
    expect(w.logged.join('\n')).toMatch(/could not be sent/);
    expect(w.logged.join('\n')).not.toContain('secret-address');
    fail = false;
    await w.advanceTo('2026-11-23T21:46:00Z');
    expect(w.sent).toHaveLength(1);
  });

  test('the tracker being down is logged and nothing is posted', async () => {
    const w = world('2026-11-22T20:00:00Z');
    startSchedule(w.deps, w.options);
    await w.advanceTo('2026-11-22T21:44:00Z');
    (w.deps.tracker as InMemoryTracker).failNextCall();
    await w.advanceTo('2026-11-22T21:46:00Z');
    expect(w.sent).toEqual([]);
    expect(w.logged.join('\n')).toMatch(/could not be sent/);
  });

  test('a summary that would arrive long after its time is skipped, not sent late', async () => {
    const w = world('2026-11-22T20:00:00Z');
    startSchedule(w.deps, w.options);
    // The machine was asleep: when the timer finally runs, the stand-up was hours ago.
    w.jump('2026-11-23T02:00:00Z');
    await w.advanceTo('2026-11-23T02:01:00Z');
    expect(w.sent).toEqual([]);
    expect(w.logged.join('\n')).toMatch(/skipped/);
    await w.advanceTo('2026-11-23T21:46:00Z');
    expect(w.sent).toHaveLength(1);
  });

  test('the summary is made with the settings in the store when it is due, not those at start-up', async () => {
    const w = world('2026-11-22T20:00:00Z');
    const store = openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() });
    const live = composeLive(w.deps.config, {}, { store });
    // As the server starts it: the adapters of this test's world, the config as the store has it.
    const current = (): Deps => ({ ...w.deps, config: live.deps().config });
    startSchedule(w.deps, { ...w.options, current });
    const inBuild = () => w.sent.at(-1)?.card?.facts.find((fact) => fact.label === 'In build')?.value;
    await w.advanceTo('2026-11-22T21:46:00Z');
    expect(inBuild()).toMatch(/ of 4/);
    // An admin changes the limit while the server runs: the next morning's summary has it.
    store.settings.set(
      'board.limits',
      { ready: 6, 'in-build': 9, 'in-review': null, handover: null, 'in-testing': 3 },
      { name: 'Ada', email: 'ada@example.com' },
    );
    await w.advanceTo('2026-11-23T21:46:00Z');
    expect(w.sent).toHaveLength(2);
    expect(inBuild()).toMatch(/ of 9/);
    // And returning to the file's value is followed too.
    store.settings.remove('board.limits', { name: 'Ada', email: 'ada@example.com' });
    await w.advanceTo('2026-11-24T21:46:00Z');
    expect(inBuild()).toMatch(/ of 4/);
  });

  test('stopping it cancels what was pending', async () => {
    const w = world('2026-11-22T20:00:00Z');
    startSchedule(w.deps, w.options)?.stop();
    expect(w.timers()).toEqual([]);
    await w.advanceTo('2026-11-24T00:00:00Z');
    expect(w.sent).toEqual([]);
  });
});

describe('the message that is posted', () => {
  const boardOf = async (publicUrl?: string) => {
    const deps = compose(taskView(loadConfig(DEMO)));
    deps.config = { ...deps.config, server: { ...deps.config.server, ...(publicUrl ? { publicUrl } : {}) } };
    return boardMessage(await buildBoard(deps, null), deps.config);
  };

  test('carries a card as well as text: headline, a fact per column, and the lists', async () => {
    const message = await boardOf();
    const card = NotifierCardSchema.parse(message.card);
    expect(message.text).toContain('Walk the board');
    expect(card.title).toBe('Walk the board');
    expect(card.headline.length).toBeGreaterThan(0);
    expect(card.facts.map((f) => f.label)).toEqual([
      'In testing',
      'Handover',
      'In review',
      'In build',
      'Planning',
    ]);
    expect(card.facts.find((f) => f.label === 'In build')?.value).toMatch(/^\d+ of 4/);
    expect(card.sections.every((s) => s.items.length > 0)).toBe(true);
  });

  test('links back to Rangefinder only when it has been told its own public address', async () => {
    const without = await boardOf();
    expect(without.card?.link).toBeUndefined();
    expect(without.card?.sections.flatMap((s) => s.items).every((i) => i.url === undefined)).toBe(true);

    const withUrl = await boardOf('https://rangefinder.example');
    expect(withUrl.card?.link).toEqual({ text: 'Open the summary', url: 'https://rangefinder.example/walk' });
    const urls = withUrl.card?.sections.flatMap((s) => s.items).map((i) => i.url) ?? [];
    expect(urls.length).toBeGreaterThan(0);
    // The sample's defects have no address in the tracker, and a defect has no page here: no link.
    const items = withUrl.card?.sections.flatMap((s) => s.items) ?? [];
    for (const item of items) {
      if (/^(Urgent defect|Defect) /.test(item.text)) expect(item.url).toBeUndefined();
      else expect(item.url?.startsWith('https://rangefinder.example/slices/')).toBe(true);
    }
  });

  test('says which lines are defects, links a defect to its own ticket, and says what a column’s count holds', async () => {
    const deps = compose(taskView(loadConfig(DEMO)));
    const board = await buildBoard(deps, null);
    const stale = board.summary.stuck[0];
    if (!stale) throw new Error('the sample has something stale');
    board.summary.stuck = [
      {
        ...stale,
        key: 'CLAIM-70',
        title: 'Upload fails',
        defect: { urgent: true, url: 'https://tracker.example/browse/CLAIM-70' },
      },
      { ...stale, key: 'CLAIM-71', title: 'Wrong date', defect: { urgent: false, url: null } },
    ];
    board.summary.columns = board.summary.columns.map((column) =>
      column.stage === 'in-build' ? { ...column, count: 5, defects: 2, defectsNotCounted: 1 } : column,
    );
    const card = boardMessage(board, {
      server: { ...deps.config.server, publicUrl: 'https://rangefinder.example' },
    }).card;
    const lines = card?.sections.flatMap((s) => s.items) ?? [];
    expect(lines.find((i) => i.text.startsWith('Urgent defect CLAIM-70 Upload fails'))?.url).toBe(
      'https://tracker.example/browse/CLAIM-70',
    );
    expect(lines.find((i) => i.text.startsWith('Defect CLAIM-71 Wrong date'))?.url).toBeUndefined();
    expect(card?.facts.find((f) => f.label === 'In build')?.value).toMatch(
      /^5 of 4.* \(2 of them defects, 1 with no team not counted\)$/,
    );
  });

  test('a scheduled summary whose defects cannot be read is still sent, and the log says so without the cause', async () => {
    const w = world('2026-11-22T20:00:00Z');
    const real = w.deps.tracker;
    w.deps.tracker = {
      listSlices: (query) => real.listSlices(query),
      getSlice: (key) => real.getSlice(key),
      getFeature: (key) => real.getFeature(key),
      listTasks: (key) => real.listTasks(key),
      listTasksFor: (keys) => real.listTasksFor(keys),
      getNote: (key, marker) => real.getNote(key, marker),
      listDefects: async () => {
        throw new PortUnavailableError('tracker', new Error('Jira answered 400: secret detail'));
      },
    };
    startSchedule(w.deps, w.options);
    await w.advanceTo('2026-11-22T21:46:00Z');
    expect(w.sent).toHaveLength(1);
    expect(w.logged.join('\n')).toMatch(/the defects could not be read/);
    expect(w.logged.join('\n')).not.toMatch(/secret detail|Jira answered/);
  });
});

test('a card that cannot hold every item says how many it left out', async () => {
  const deps = compose(taskView(loadConfig(DEMO)));
  const board = await buildBoard(deps, null);
  const stuck = Array.from({ length: 14 }, (_, i) => ({
    key: `S-${i + 1}`,
    title: `Slice ${i + 1}`,
    stage: 'in-build' as const,
    daysSinceUpdate: 9,
  }));
  const card = boardMessage(
    { ...board, summary: { ...board.summary, stuck, blockedMore: 4 } },
    deps.config,
  ).card;
  const section = card?.sections.find((s) => s.title.startsWith('Not updated'));
  expect(section?.items).toHaveLength(10);
  expect(section?.items.at(-1)?.text).toBe('and 5 more');
  expect(card?.sections.find((s) => s.title === 'Blocked')?.items.at(-1)?.text).toBe('and 4 more');
  expect(() => NotifierCardSchema.parse(card)).not.toThrow();
});

test('the morning message says how many slices are due for a Learn review: the count only, and nothing when none is', async () => {
  const deps = compose(taskView(loadConfig(DEMO)));
  const board = await buildBoard(deps, null);
  const learn = (passed: number) => ({
    passed: [{ key: 'QUOTE-1', title: 'A secret title', team: 'sales', reviewOn: '2026-11-01', days: 27 }],
    more: 0,
    counts: { notReached: 2, passed, noDate: 1 },
    notRead: 0,
  });
  const due = boardMessage({ ...board, learn: learn(3) }, deps.config);
  const line = 'Due for a Learn review: 3 slices released with the review date reached and no decision.';
  expect(due.text.split('\n')).toContain(line);
  expect(due.markdown.split('\n')).toContain(line);
  expect(due.card?.sections.at(-1)).toEqual({ title: 'Learn', items: [{ text: line }] });
  // The count only: no slice is named in it.
  expect(`${due.text}${JSON.stringify(due.card)}`).not.toMatch(/QUOTE-1|A secret title/);
  const one = boardMessage({ ...board, learn: learn(1) }, deps.config);
  expect(one.text).toContain(
    'Due for a Learn review: 1 slice released with the review date reached and no decision.',
  );
  const none = boardMessage({ ...board, learn: learn(0) }, deps.config);
  expect(none.text).not.toContain('Learn');
  expect(boardMessage(board, deps.config).text).toBe(none.text);
});
