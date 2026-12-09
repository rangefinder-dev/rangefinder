import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import {
  FlowResponseSchema,
  mdText,
  type Report,
  ReportResponseSchema,
  reportMarkdown,
} from '@rangefinder-dev/core';
import { PortUnavailableError, type Tracker } from '@rangefinder-dev/ports';
import { md } from '@rangefinder-dev/release';
import { buildReport } from '@rangefinder-dev/reporting';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { BoardResponseSchema } from './board.js';
import { MAX_REPORT_TICKET_READS, REPORTING_KEPT_MS } from './reporting.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const quiet = { logError: () => undefined };
/** The day the sample is dated from and the report is read on: a fixed Monday, never the real clock. */
const FIXED_NOW = Date.parse('2026-11-23T09:00:00.000Z');
const FIXED = { clock: { now: () => new Date(FIXED_NOW) } };

function setup(
  options: {
    modules?: Record<string, boolean>;
    config?: Record<string, unknown>;
    tracker?: (tracker: Tracker) => Tracker;
    keptMs?: number;
  } = {},
) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, reporting: true, ...options.modules },
    ...(options.modules?.release ? { release: { flagLevel: 'gradual' } } : {}),
    ...options.config,
  });
  // One clock for the sample, the app and the report cache: `later` moves all three together.
  let now = FIXED_NOW;
  let deps: Deps = compose(config, {}, { clock: { now: () => new Date(now) } });
  if (options.tracker) deps = { ...deps, tracker: options.tracker(deps.tracker) };
  const app = createApp(deps, {
    ...quiet,
    reporting: { now: () => now, ...(options.keptMs === undefined ? {} : { keptMs: options.keptMs }) },
    releasePack: { keptMs: 0 },
  });
  const flow = async (query = '') =>
    FlowResponseSchema.parse(await (await app.request(`/api/reporting/flow${query}`)).json());
  const report = async (query = ''): Promise<Report> =>
    ReportResponseSchema.parse(await (await app.request(`/api/reporting/report${query}`)).json()).report;
  return {
    deps,
    app,
    flow,
    report,
    later: (ms: number) => {
      now += ms;
    },
  };
}
/** A tracker that counts what is asked of it, and may be made to fail at reading history. */
function counting(counts: Record<string, number>, failHistory = false) {
  return (inner: Tracker): Tracker =>
    new Proxy(inner, {
      get(target, property) {
        const value = Reflect.get(target, property, target) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          const name = String(property);
          counts[name] = (counts[name] ?? 0) + 1;
          if (failHistory && name === 'stageHistory') {
            return Promise.reject(
              new PortUnavailableError('tracker', new Error('Jira answered 500 tok-secret')),
            );
          }
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
}
const allLines = (report: Report) => [
  ...report.delivered.groups.flatMap((group) => group.lines),
  ...(report.delivered.notSwitchedOn ?? []),
  ...report.inProgress.lines,
  ...report.forecast.lines,
  ...report.decisionsNeeded.lines,
  ...report.changed.lines,
];

test('with modules.reporting off there is nothing there, and the modules answer is as it always was', async () => {
  const app = createApp(compose(loadConfig(DEMO)), quiet);
  for (const path of ['/api/reporting/flow', '/api/reporting/report', '/api/reporting/anything']) {
    const res = await app.request(path);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  }
  const me = (await (await app.request('/api/me')).json()) as { modules: unknown };
  expect(me.modules).toEqual({ plan: false, review: true, boardSummary: true });
});

test('the flow measures of the sample: twelve weeks, every figure with what it rests on', async () => {
  const { flow, app } = setup();
  const body = await flow();
  expect(body.team).toBeNull();
  expect(body.missing).toEqual([]);
  expect(body.flow?.zone).toBe('UTC');
  expect(body.flow?.historyWeeks).toBe(12);
  expect(body.flow?.throughput.released.total).toBeGreaterThanOrEqual(12);
  expect(body.flow?.cycleTime.committedToReleased.why).toBeNull();
  // The five DORA measures, none of them invented: there is no source of deployments.
  expect(body.dora).toHaveLength(5);
  expect(body.dora.every((one) => one.value === null && /^n\/a: needs /.test(one.why ?? ''))).toBe(true);
  // The forecast is for the committed work not yet released, nearest to release first.
  expect(body.forecast?.why).toBeNull();
  // Within a stage, in the tracker's order of priority: QUOTE-4 is ranked above QUOTE-3.
  expect(body.queue.map((one) => one.key).slice(0, 3)).toEqual(['QUOTE-5', 'QUOTE-4', 'QUOTE-3']);
  expect(body.queue.some((one) => ['RENEW-3', 'RENEW-4', 'OPS-7', 'QUOTE-6'].includes(one.key))).toBe(false);
  expect(body.forecast?.items).toHaveLength(body.queue.length);
  // What is in each column now is the Team board's own count.
  const board = BoardResponseSchema.parse(await (await app.request('/api/board')).json());
  expect(body.columns?.map((one) => [one.stage, one.count, one.limit, one.state])).toEqual(
    board.summary.columns.map((one) => [one.stage, one.count, one.limit, one.state]),
  );
  expect(body.countBy).toBe('slice');
});

test("the measures are of the team's system: no person is named anywhere in them", async () => {
  const { flow } = setup({ modules: { specify: true, release: true } });
  const text = JSON.stringify(await flow());
  expect(text).not.toMatch(/Demo User|Priya|Nair|demo@example|assignee|author/i);
});

test('one team is given its own measures, and a team name that could not be one is refused', async () => {
  const { flow, app } = setup();
  const claims = await flow('?team=claims');
  const all = await flow('?team=*');
  expect(claims.team).toBe('claims');
  expect(claims.flow?.throughput.released.total).toBeLessThan(all.flow?.throughput.released.total ?? 0);
  expect(claims.queue.every((one) => one.key.startsWith('CLAIM-'))).toBe(true);
  expect((await app.request('/api/reporting/flow?team=%00')).status).toBe(400);
});

test('the report of the sample has the five parts, each line traced to a slice, a release or a column', async () => {
  const { report } = setup();
  const made = await report();
  expect(
    made.delivered.groups.map((group) => [group.feature, group.lines.map((one) => one.ref?.key)]),
  ).toEqual([['Get a quote and buy', ['QUOTE-6']]]);
  expect(made.delivered.groups[0]?.lines[0]?.quoted[0]).toMatch(/\.$/);
  expect(made.delivered.notSwitchedOn).toBeNull();
  expect(made.inProgress.lines.filter((one) => one.rule === 'column')).toHaveLength(3);
  expect(made.inProgress.lines.filter((one) => one.rule === 'in-flight').map((one) => one.ref?.key)).toEqual([
    'CLAIM-3',
    'CLAIM-4',
    'CLAIM-5',
    'CLAIM-1',
  ]);
  expect(made.inProgress.lines.find((one) => one.rule === 'unplanned')?.says).toMatch(
    /^Unplanned work: of the \d+ slices? and \d+ defects? that reached proved in the period/,
  );
  expect(made.forecast.why).toBeNull();
  expect(made.forecast.lines.length).toBeGreaterThan(3);
  expect(made.decisionsNeeded.lines.map((one) => one.rule)).toContain('blocked');
  expect(made.trends).toHaveLength(7);
  expect(made.missing).toEqual([]);
  for (const line of allLines(made)) {
    expect(line.rule.length).toBeGreaterThan(0);
    // A line about a whole column, or about all the work finished, comes from no one ticket.
    if (line.rule !== 'column' && line.rule !== 'unplanned') expect(line.ref).not.toBeNull();
  }
  const text = reportMarkdown(made);
  expect(text).toContain('## 1. Delivered');
  expect(text).toContain('**QUOTE-6**');
});

test('the period can be chosen by its first day, and a day that is none is refused', async () => {
  const { report, app } = setup();
  const since = new Date(FIXED_NOW - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const made = await report(`?since=${since}`);
  expect(made.period.since).toBe(`${since}T00:00:00.000Z`);
  const delivered = made.delivered.groups.flatMap((group) => group.lines.map((one) => one.ref?.key));
  expect(delivered).toContain('QUOTE-1');
  expect(delivered).toContain('QUOTE-6');
  for (const bad of ['tomorrow', '2026-02-31', '2099-01-01', '1999-01-01']) {
    const res = await app.request(`/api/reporting/report?since=${bad}`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'bad_period' });
  }
});

test('with the release module on, a release with a flag not on for users is "deployed, not yet switched on"', async () => {
  const { report } = setup({ modules: { release: true } });
  const made = await report();
  expect(made.delivered.groups).toEqual([]);
  expect(made.delivered.notSwitchedOn?.map((one) => [one.ref?.key, one.says.split('; ')[1]])).toEqual([
    ['QUOTE-6', 'nothing is recorded of its flag.'],
  ]);
});

test('a release that is due with no decision recorded is a decision needed, until one is recorded', async () => {
  const { report, app, later } = setup({ modules: { release: true }, keptMs: 0 });
  const before = await report();
  const undecided = before.decisionsNeeded.lines.find((one) => one.rule === 'release-undecided');
  expect(undecided?.ref).toMatchObject({ kind: 'release', key: 'rel-2026-11', title: '2026.11' });
  expect(undecided?.by).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  // A release with no date is not "due": nothing is said of it.
  expect(before.decisionsNeeded.lines.some((one) => one.ref?.key === 'rel-2026-12')).toBe(false);

  const pack = (await (await app.request('/api/releases/rel-2026-11')).json()) as { hash: string };
  const decided = await app.request('/api/releases/rel-2026-11/decision', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      decision: 'do-not-release',
      reason: 'The pilot group is not ready',
      packHash: pack.hash,
    }),
  });
  expect(decided.status).toBe(200);
  // The decision was made today: it is in a period that takes in today, not in last week's.
  // The fixed clock does not move on its own, so the report is read a minute after the decision.
  later(60_000);
  const after = await report(`?since=${daysAgo(0)}`);
  expect(after.decisionsNeeded.lines.some((one) => one.rule === 'release-undecided')).toBe(false);
  const recorded = after.changed.lines.find((one) => one.rule === 'release-decision');
  expect(recorded?.says).toMatch(/^Decided on \d{4}-\d{2}-\d{2}: do not release\.$/);
  expect(recorded?.quoted).toEqual(['The pilot group is not ready', 'Recorded by Demo User']);
});

test('with the Specify module on, an open question that would change the build is a decision needed', async () => {
  const { report } = setup({ modules: { specify: true, plan: true } });
  const made = await report();
  const asked = made.decisionsNeeded.lines.find((one) => one.rule === 'open-question');
  expect(asked).toMatchObject({
    ref: { kind: 'slice', key: 'CLAIM-1' },
    quoted: [
      'What is the largest amount that can be claimed for one item during the pilot?',
      'Who would know: Head of claims',
    ],
    by: null,
  });
  // People are named only in what was recorded with their name, never in a measure or a count.
  const outside = JSON.stringify({ ...made, decisionsNeeded: null, changed: null });
  expect(outside).not.toMatch(/Priya|Demo User/);
});

test('a failed reading of the history gives a report that says what is missing, not a wrong one', async () => {
  const logged: unknown[] = [];
  const counts: Record<string, number> = {};
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({ ...base, modules: { ...base.modules, reporting: true } });
  const deps = compose(config, {}, FIXED);
  const app = createApp(
    { ...deps, tracker: counting(counts, true)(deps.tracker) },
    { logError: (error) => logged.push(error) },
  );
  const flowRes = await app.request('/api/reporting/flow');
  expect(flowRes.status).toBe(200);
  const flow = FlowResponseSchema.parse(await flowRes.json());
  expect(flow.flow).toBeNull();
  expect(flow.forecast).toBeNull();
  expect(flow.missing.join(' ')).toMatch(/history of the tracker could not be read/);
  // The cause goes to the log and never to the page.
  expect(JSON.stringify(flow)).not.toContain('tok-secret');
  expect(logged.length).toBeGreaterThan(0);
  // What can still be read is still there.
  expect(flow.columns).toHaveLength(3);

  const { report } = ReportResponseSchema.parse(await (await app.request('/api/reporting/report')).json());
  expect(report.delivered.groups).toEqual([]);
  expect(report.delivered.notes.join(' ')).toMatch(/is not known/);
  expect(report.forecast.why).toMatch(/^n\/a: /);
  expect(report.trends).toEqual([]);
  expect(report.missing.join(' ')).toMatch(/history of the tracker could not be read/);
  expect(report.inProgress.lines.length).toBeGreaterThan(0);
  const text = reportMarkdown(report);
  expect(text).toContain('## What this report could not read');
  expect(text).not.toMatch(/Nothing was released in the period/);
});

test('a tracker that keeps no history says so, and every measure is n/a', async () => {
  const { flow } = setup({
    tracker: (inner) =>
      new Proxy(inner, {
        get: (target, property) => {
          if (property === 'stageHistory') return undefined;
          const value = Reflect.get(target, property, target) as unknown;
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }),
  });
  const body = await flow();
  expect(body.flow).toBeNull();
  expect(body.missing.join(' ')).toMatch(/gives no history/);
});

test('a page costs the tracker one reading, held for minutes: asking again costs nothing', async () => {
  const counts: Record<string, number> = {};
  const { flow, report, later } = setup({ tracker: counting(counts) });
  await flow();
  await report();
  const first = { ...counts };
  expect(first.stageHistory).toBe(1);
  await flow();
  await report();
  await flow();
  expect(counts).toEqual(first);
  later(REPORTING_KEPT_MS + 1);
  await flow();
  expect(counts.stageHistory).toBe(2);
});

test('the notes of at most so many tickets are read for a report, each ticket once', async () => {
  const counts: Record<string, number> = {};
  const { report } = setup({
    modules: { specify: true, plan: true, release: true },
    tracker: counting(counts),
  });
  await report();
  const reads = (counts.getNotes ?? 0) + (counts.getNote ?? 0);
  expect(reads).toBeGreaterThan(0);
  expect(counts.getNotes ?? 0).toBeLessThanOrEqual(MAX_REPORT_TICKET_READS);
  // One reading of a ticket serves its specification, its release decisions and its flag.
  expect(counts.getNote ?? 0).toBe(0);
});

test('text from a ticket reaches the report only as a title or in quotation, and is neutralised in Markdown', async () => {
  const evil = '<img src=x onerror=alert(1)> [x](https://evil.example) **b** @all';
  const { report } = setup({
    tracker: (inner) =>
      new Proxy(inner, {
        get: (target, property) => {
          const value = Reflect.get(target, property, target) as unknown;
          if (property !== 'listSlices') return typeof value === 'function' ? value.bind(target) : value;
          return async (query: unknown) => {
            const list = await target.listSlices(query as never);
            return {
              ...list,
              slices: list.slices.map((slice) => ({
                ...slice,
                title: evil,
                intent: evil,
                url: 'javascript:alert(1)',
              })),
            };
          };
        },
      }),
  });
  const made = await report();
  expect(
    allLines(made)
      .map((one) => one.says)
      .join('\n'),
  ).not.toMatch(/img|evil|@all/);
  // An address that is not a plain https one never becomes a link.
  expect(allLines(made).every((one) => one.ref === null || one.ref.url === null)).toBe(true);
  const text = reportMarkdown(made);
  expect(text).not.toMatch(/(?<!\\)</);
  expect(text).not.toMatch(/(?<!\\)\]\(/);
  expect(text).not.toMatch(/(?<!\\)@all/);
});

test('the report escapes text exactly as the release documents do', () => {
  for (const text of [
    '<b>x</b> [a](b) `c` *d* _e_ #f ~g |h \\i',
    'https://evil.example www.evil.example @everyone',
    'one\ntwo‮three​ four & five',
    'x'.repeat(900),
  ]) {
    expect(mdText(text)).toBe(md(text));
  }
});

test('nothing in the reporting code asks a model or writes to the tracker', () => {
  const source = readFileSync(fileURLToPath(new URL('./reporting.ts', import.meta.url)), 'utf8');
  expect(source).not.toMatch(/\bagent\b|trackerWriter|trackerMoves|upsertNote|\.record\(/);
});

// --- after review: no confident sentence unless the data behind it was read ---

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number): string => new Date(FIXED_NOW - days * DAY_MS).toISOString().slice(0, 10);
/** A tracker with some of its answers replaced. */
function replacing(replace: (target: Tracker) => Partial<Record<keyof Tracker, unknown>>) {
  return (inner: Tracker): Tracker => {
    const own = replace(inner) as Record<string | symbol, unknown>;
    return new Proxy(inner, {
      get(target, property) {
        if (property in own) return own[property];
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  };
}

test('C1: a tracker that reads no defects says so everywhere: never 0 defects', async () => {
  const { flow, report } = setup({
    tracker: replacing((target) => ({
      readsDefects: () => false,
      listDefects: async () => ({ defects: [], problems: [] }),
      stageHistory: async (query: never, options: never) => {
        const read = await target.stageHistory?.(query, options);
        if (!read) throw new Error('no history');
        return { ...read, items: read.items.filter((item) => item.kind !== 'defect'), defectsRead: false };
      },
    })),
  });
  const body = await flow();
  expect(body.flow?.rework.defectsRaised).toMatchObject({
    total: null,
    why: 'n/a: this tracker reads no defects.',
  });
  expect(body.flow?.trends.find((one) => one.id === 'defects-raised')).toMatchObject({
    word: 'n/a',
    why: 'n/a: this tracker reads no defects.',
  });
  const made = await report();
  expect(made.inProgress.lines.find((one) => one.rule === 'unplanned')?.says).toBe(
    'Unplanned work: n/a: this tracker reads no defects, so unplanned work cannot be told from planned.',
  );
  expect(made.delivered.rework).toMatch(/defects raised n\/a \(this tracker reads no defects\)/);
  expect(reportMarkdown(made)).not.toMatch(/\b0 defects/);
});

test('C2: a period that begins before the history read is held to it, and the report says which period it covers', async () => {
  const { report } = setup({ config: { reporting: { weeks: 6 } } });
  const made = await report(`?since=${daysAgo(20 * 7)}`);
  const window = new Date(made.period.since).getTime();
  // The window is six whole weeks before the week under way: nothing earlier was read.
  expect((FIXED_NOW - window) / DAY_MS).toBeLessThan(7 * 7 + 1);
  expect(made.period.note).toMatch(
    /^The period asked for began on \d{4}-\d{2}-\d{2}\. The history is read from \d{4}-\d{2}-\d{2} \(reporting\.weeks is 6\), so this report covers the time from then\.$/,
  );
  expect(reportMarkdown(made)).toMatch(
    /^# Report for every team: \d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}\n\n_The period asked for began on/,
  );
});

test('C2: a slice the history alone knows is named by its key and its date, not only counted', async () => {
  const { report } = setup();
  const made = await report(`?since=${daysAgo(30)}`);
  const unlisted = made.delivered.unlisted.map((one) => [
    one.ref?.key,
    /^Released on \d{4}-\d{2}-\d{2}\. Known from the history alone/.test(one.says),
  ]);
  expect(unlisted).toEqual([
    ['CLAIM-85', true],
    ['CLAIM-86', true],
    ['QUOTE-85', true],
    ['QUOTE-86', true],
  ]);
});

test('C3: a team name no ticket carries is said to be unknown, with the teams there are, and nothing else is read', async () => {
  const counts: Record<string, number> = {};
  const { app } = setup({ tracker: counting(counts) });
  const body = FlowResponseSchema.parse(await (await app.request('/api/reporting/flow?team=Claims')).json());
  expect(body.flow).toBeNull();
  expect(body.columns).toBeNull();
  expect(body.queue).toEqual([]);
  expect(body.missing).toEqual([
    'Nothing is known for the team "Claims": no ticket carries that name. Team names are matched exactly, and there is a team "claims". The teams that exist: claims, sales.',
  ]);
  const { report } = ReportResponseSchema.parse(
    await (await app.request('/api/reporting/report?team=Claims')).json(),
  );
  expect(report.delivered.notes[0]).toMatch(
    /^What was delivered is not known for this team\. Nothing is known for the team "Claims"/,
  );
  expect(report.inProgress.notes[0]).toMatch(/^What is in progress is not known for this team\./);
  expect(report.inProgress.lines).toEqual([]);
  expect(report.forecast.why).toBe('n/a: nothing is known for this team.');
  expect(reportMarkdown(report)).not.toMatch(/Nothing was released|Nothing is being worked on|None found/);
  // The teams were asked for, and nothing was read for a team that is not one.
  expect(counts.stageHistory).toBeUndefined();
  expect(counts.listDefects).toBeUndefined();

  const nobody = FlowResponseSchema.parse(
    await (await app.request('/api/reporting/flow?team=platform')).json(),
  );
  expect(nobody.missing[0]).toBe(
    'Nothing is known for the team "platform": no ticket carries that name. The teams that exist: claims, sales.',
  );
});

test('C3: a team whose tickets the history does not hold is not reported as having delivered nothing', async () => {
  const { report } = setup({
    tracker: replacing((target) => ({
      stageHistory: async (query: { owningTeam?: string }, options: never) => {
        const read = await target.stageHistory?.(query as never, options);
        if (!read) throw new Error('no history');
        return query.owningTeam === 'claims' ? { ...read, items: [] } : read;
      },
    })),
  });
  const made = await report('?team=claims');
  expect(made.delivered.notes[0]).toMatch(
    /^What was delivered is not known for this team\. The history read holds no ticket of the team "claims"/,
  );
  expect(made.inProgress.lines).toEqual([]);
});

test('the default period is the last whole week, Monday to Sunday in UTC', async () => {
  const { report } = setup();
  const made = await report();
  const since = new Date(made.period.since);
  const until = new Date(made.period.until);
  expect(since.getUTCDay()).toBe(1);
  expect(until.getTime() - since.getTime()).toBe(7 * DAY_MS);
  expect(until.getTime()).toBeLessThanOrEqual(FIXED_NOW);
  expect(FIXED_NOW - until.getTime()).toBeLessThan(7 * DAY_MS);
});

test('I6: text of any length from a ticket never breaks the report', async () => {
  const long = 'x'.repeat(20_000);
  const { app } = setup({
    tracker: replacing((target) => ({
      listSlices: async (query: never) => {
        const list = await target.listSlices(query);
        return {
          ...list,
          slices: list.slices.map((slice) => ({
            ...slice,
            title: long,
            intent: long,
            blockers: slice.blockers.map((blocker) => ({ ...blocker, title: long.slice(0, 200) })),
          })),
        };
      },
    })),
  });
  const res = await app.request('/api/reporting/report');
  expect(res.status).toBe(200);
  expect(ReportResponseSchema.safeParse(await res.json()).success).toBe(true);
});

test('I6: a report that does not fit its own shape is an error that says so, never a page that will not load', async () => {
  const logged: unknown[] = [];
  const deps = compose(
    RangefinderConfigSchema.parse({
      ...loadConfig(DEMO),
      modules: { ...loadConfig(DEMO).modules, reporting: true },
    }),
    {},
    FIXED,
  );
  const app = createApp(deps, {
    logError: (error) => logged.push(error),
    reporting: {
      build: (input) => ({ ...buildReport(input), team: 'y'.repeat(999) }),
    },
  });
  const res = await app.request('/api/reporting/report');
  expect(res.status).toBe(500);
  expect(await res.json()).toEqual({ error: 'report_invalid' });
  expect(String(logged[0])).toMatch(/did not fit its shape: team/);
});

test('I7: a history that is not one is the history not being read: never a crash, never a measure', async () => {
  for (const bad of [
    { key: 'X-1', kind: 'slice', owningTeam: null, transitions: [{ stage: 'ready', at: 'not a time' }] },
    {
      key: 'X-1',
      kind: 'slice',
      owningTeam: null,
      transitions: [{ stage: 'nowhere', at: new Date(FIXED_NOW).toISOString() }],
    },
    { key: 'X-1', kind: 'person', owningTeam: null, transitions: [] },
    'nonsense',
  ]) {
    const logged: unknown[] = [];
    const base = loadConfig(DEMO);
    const deps = compose(
      RangefinderConfigSchema.parse({ ...base, modules: { ...base.modules, reporting: true } }),
      {},
      FIXED,
    );
    const tracker = replacing((target) => ({
      stageHistory: async (query: never, options: never) => {
        const read = await target.stageHistory?.(query, options);
        return { ...read, items: [bad] };
      },
    }))(deps.tracker);
    const app = createApp({ ...deps, tracker }, { logError: (error) => logged.push(error) });
    const res = await app.request('/api/reporting/flow');
    expect(res.status).toBe(200);
    const body = FlowResponseSchema.parse(await res.json());
    expect(body.flow).toBeNull();
    expect(body.missing.join(' ')).toMatch(/history of the tracker could not be read/);
    expect(logged.length).toBeGreaterThan(0);
  }
});

test('I8: sixty different periods cost the tracker what one does', async () => {
  const counts: Record<string, number> = {};
  const { app, deps } = setup({
    modules: { specify: true, plan: true, release: true },
    tracker: counting(counts),
  });
  expect((await app.request('/api/reporting/report')).status).toBe(200);
  const first = { ...counts };
  expect(first.stageHistory).toBe(1);
  for (let days = 1; days <= 60; days += 1) {
    const res = await app.request(`/api/reporting/report?since=${daysAgo(days)}`);
    expect(res.status).toBe(200);
  }
  // Not one more reading of the history, the slices, the board, the defects or the releases.
  for (const read of ['stageHistory', 'listSlices', 'listTasksFor', 'listDefects', 'listTeams']) {
    expect(counts[read], read).toBe(first[read]);
  }
  // A ticket's notes and a feature are each read once, whichever periods name them: sixty periods
  // that between them name every slice cost no more than one reading of each.
  const { slices } = await deps.tracker.listSlices({ released: { withinDays: 90 } });
  expect(counts.getNotes ?? 0).toBeLessThanOrEqual(slices.length);
  expect(counts.getFeature ?? 0).toBeLessThanOrEqual(3);
});

test('I8: one person may build only so many reports in five minutes, and is told so', async () => {
  const base = loadConfig(DEMO);
  const deps = compose(
    RangefinderConfigSchema.parse({ ...base, modules: { ...base.modules, reporting: true } }),
    {},
    FIXED,
  );
  const app = createApp(deps, { ...quiet, reporting: { budget: 3 } });
  for (let days = 1; days <= 3; days += 1) {
    expect((await app.request(`/api/reporting/report?since=${daysAgo(days)}`)).status).toBe(200);
  }
  const refused = await app.request(`/api/reporting/report?since=${daysAgo(9)}`);
  expect(refused.status).toBe(429);
  expect(await refused.json()).toEqual({ error: 'too_many_reports' });
  // One already built is still there to be read.
  expect((await app.request(`/api/reporting/report?since=${daysAgo(2)}`)).status).toBe(200);
});

test('I8: what is held is let go oldest first, never all at once', async () => {
  const counts: Record<string, number> = {};
  const base = loadConfig(DEMO);
  const deps = compose(
    RangefinderConfigSchema.parse({ ...base, modules: { ...base.modules, reporting: true } }),
    {},
    FIXED,
  );
  const app = createApp(
    { ...deps, tracker: counting(counts)(deps.tracker) },
    { ...quiet, reporting: { maxHeld: 3 } },
  );
  await app.request('/api/reporting/flow?team=claims');
  await app.request('/api/reporting/flow?team=sales');
  await app.request('/api/reporting/flow');
  expect(counts.stageHistory).toBe(3);
  // The newest are still held.
  await app.request('/api/reporting/flow?team=sales');
  await app.request('/api/reporting/flow');
  expect(counts.stageHistory).toBe(3);
});

test('I8: a page of another site cannot have a report built for it', async () => {
  const { app } = setup();
  for (const path of ['/api/reporting/flow', '/api/reporting/report']) {
    const res = await app.request(path, { headers: { 'sec-fetch-site': 'cross-site' } });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'cross_site' });
  }
});

test('something recorded from the app drops what the report holds, so it never goes on saying what is no longer so', async () => {
  // Held for the usual five minutes: only the write lets it go.
  const { report, app } = setup({ modules: { release: true } });
  expect((await report()).decisionsNeeded.lines.some((one) => one.rule === 'release-undecided')).toBe(true);
  const pack = (await (await app.request('/api/releases/rel-2026-11')).json()) as { hash: string };
  const decided = await app.request('/api/releases/rel-2026-11/decision', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ decision: 'release', reason: 'Proved', packHash: pack.hash }),
  });
  expect(decided.status).toBe(200);
  expect((await report()).decisionsNeeded.lines.some((one) => one.rule === 'release-undecided')).toBe(false);
});

test('what weakens the figures travels with them: in the measures, and in parts 1 to 3 of the report', async () => {
  const caveat = '2 tickets have in their past "Waiting", a status that is not mapped to a stage.';
  const { flow, report } = setup({
    tracker: replacing((target) => ({
      stageHistory: async (query: never, options: never) => {
        const read = await target.stageHistory?.(query, options);
        return { ...read, notes: [caveat] };
      },
    })),
  });
  expect((await flow()).notes).toEqual([caveat]);
  const made = await report();
  expect(made.delivered.notes).toContain(caveat);
  expect(made.inProgress.notes).toContain(caveat);
  expect(made.forecast.notes).toContain(caveat);
  expect(made.missing).not.toContain(caveat);
});

test('with fix versions as deployments, the DORA measures stop saying there is no source, and say plainly what a deployment is here', async () => {
  const { flow } = setup({ modules: { release: true } });
  const body = await flow();
  expect(body.dora).toHaveLength(5);
  expect(body.dora.some((one) => /No source of deployments is set up/.test(one.why ?? ''))).toBe(false);
  // At least the count of deployments is measured: the released fix versions in the window.
  expect(body.dora.some((one) => one.value !== null)).toBe(true);
  expect(body.notes.join(' ')).toMatch(/A deployment here is a fix version the tracker marks released/);
});

test('where a fix version still means a release, there is still no source of deployments', async () => {
  const { flow } = setup({
    modules: { release: true },
    config: { release: { flagLevel: 'gradual', deploymentMeaning: 'release' } },
  });
  const body = await flow();
  expect(body.dora.every((one) => one.value === null && /^n\/a: needs /.test(one.why ?? ''))).toBe(true);
});

test('the slice measures are in the flow: committed to proved, proved to released, and the stock between, for a team and never a person', async () => {
  const { flow } = setup();
  const body = await flow('?team=claims');
  const measures = body.flow?.sliceMeasures;
  expect(measures?.committedToProved).toBeDefined();
  expect(measures?.provedToReleased).toBeDefined();
  expect(measures?.stockBetween.now).toBeGreaterThanOrEqual(0);
  expect(JSON.stringify(measures)).not.toMatch(/@|assignee|person/);
});
