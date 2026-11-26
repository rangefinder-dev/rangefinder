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
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { BoardResponseSchema } from './board.js';
import { MAX_REPORT_TICKET_READS, REPORTING_KEPT_MS } from './reporting.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const quiet = { logError: () => undefined };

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
  let deps: Deps = compose(config, {});
  if (options.tracker) deps = { ...deps, tracker: options.tracker(deps.tracker) };
  let now = Date.now();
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
  expect(body.countBy).toBe('task');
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
  expect(made.inProgress.lines.filter((one) => one.rule === 'column')).toHaveLength(5);
  expect(made.inProgress.lines.filter((one) => one.rule === 'in-flight').map((one) => one.ref?.key)).toEqual([
    'CLAIM-4',
    'CLAIM-5',
    'CLAIM-3',
    'CLAIM-1',
  ]);
  expect(made.inProgress.lines.find((one) => one.rule === 'unplanned')?.says).toMatch(
    /^Unplanned work: \d+ of the \d+ items the team finished in the period/,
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
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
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
  const { report, app } = setup({ modules: { release: true }, keptMs: 0 });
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
  const after = await report();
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
  const deps = compose(config, {});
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
  expect(flow.columns).toHaveLength(5);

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
