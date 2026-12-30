import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compose,
  loadConfig,
  type RangefinderConfig,
  RangefinderConfigSchema,
} from '@rangefinder-dev/compose';
import { FlowResponseSchema, flowMeasures, historySince, REPORT_BANNER } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { type CheckParts, checkSetup } from './check.js';
import { type Io, run } from './main.js';
import { formatFlow } from './reporting-commands.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const REPORTING = fileURLToPath(new URL('../../../config/demo.reporting.yaml', import.meta.url));

/** The day the sample is dated from and the commands are read on: a fixed Monday, never the real clock. */
const FIXED_NOW = Date.parse('2026-11-23T09:00:00.000Z');

function io(config = REPORTING) {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    env: { RANGEFINDER_CONFIG: config },
    clock: { now: () => new Date(FIXED_NOW) },
  };
  return { out, err, value };
}

test('the demo with reporting on is a config that loads', () => {
  const config = loadConfig(REPORTING);
  expect(config.modules.reporting).toBe(true);
  expect(config.reporting?.weeks).toBe(12);
});

test('reporting has one setting, bounded, and an unknown one is refused', () => {
  const base = loadConfig(DEMO);
  const parse = (reporting: unknown) => RangefinderConfigSchema.safeParse({ ...base, reporting }).success;
  expect(parse({})).toBe(true);
  expect(parse({ weeks: 26 })).toBe(true);
  expect(parse({ weeks: 27 })).toBe(false);
  expect(parse({ weeks: 5 })).toBe(false);
  expect(parse({ timeZone: 'Australia/Melbourne' })).toBe(false);
  // Left out of the modules, it is off.
  expect(base.modules.reporting).toBeUndefined();
});

test('report prints the five-part report as Markdown', async () => {
  const t = io();
  expect(await run(['report'], t.value)).toBe(0);
  const text = t.out.join('\n');
  expect(text).toMatch(/^# Report for every team: \d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}/);
  for (const heading of [
    '## 1. Delivered',
    '## 2. In progress',
    '## 3. Forecast',
    '## 4. Decisions needed from you',
    '## 5. What has changed',
    '## Trends',
  ]) {
    expect(text).toContain(heading);
  }
  expect(text).toContain(REPORT_BANNER);
  expect(text).toContain('**QUOTE-6**');
  expect(text).toContain('Unplanned work: ');
  // The book's name for the stage is changing: no new text prints the old one.
  expect(text).not.toMatch(/being sliced/i);
});

test('report takes a team and a day to start from, and refuses a day that is none', async () => {
  const claims = io();
  expect(
    await run(
      [
        'report',
        '--team',
        'claims',
        '--since',
        new Date(FIXED_NOW - 20 * 86_400_000).toISOString().slice(0, 10),
      ],
      claims.value,
    ),
  ).toBe(0);
  expect(claims.out.join('\n')).toMatch(/^# Report for claims: /);
  expect(claims.out.join('\n')).not.toContain('QUOTE-6');
  const bad = io();
  expect(await run(['report', '--since', 'last week'], bad.value)).toBe(5);
  expect(bad.err.join('\n')).toMatch(/--since needs a day as YYYY-MM-DD/);
  expect(bad.out).toEqual([]);
});

test('report --out writes the file, for its owner only, and prints nothing of it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-report-'));
  const file = join(dir, 'weekly.md');
  const t = io();
  expect(await run(['report', '--out', file], t.value)).toBe(0);
  expect(t.out).toEqual([]);
  expect(readFileSync(file, 'utf8')).toContain('## 1. Delivered');
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(t.err.join('\n')).toMatch(/Wrote the report to /);
});

test('report --out refuses to write inside a repository, before anything is read', async () => {
  const inside = fileURLToPath(new URL('../../../report.md', import.meta.url));
  const t = io();
  expect(await run(['report', '--out', inside], t.value)).toBe(5);
  expect(t.err.join('\n')).toMatch(/inside the repository/);
  expect(existsSync(inside)).toBe(false);
});

test('flow prints the measures in words, each with what it rests on, and names nobody', async () => {
  const t = io();
  expect(await run(['flow'], t.value)).toBe(0);
  const text = t.out.join('\n');
  expect(text).toContain(REPORT_BANNER);
  expect(text).toMatch(/Slices reaching proved each week \(the team's throughput\): [\d, ]+/);
  expect(text).toMatch(/Slices released each week \(the slice's own measure\): [\d, ]+/);
  expect(text).toMatch(
    /The team's cycle time, planning to proved: median [\d.]+ days, 85th percentile [\d.]+ days, from \d+ slices/,
  );
  expect(text).toMatch(/Change lead time: n\/a: needs /);
  expect(text).toMatch(/Forecast: /);
  expect(text).not.toMatch(/Demo User|Priya/);
  expect(text).not.toMatch(/being sliced/i);
});

test('flow --json is the same answer the app is given', async () => {
  const t = io();
  expect(await run(['flow', '--json', '--team', 'sales'], t.value)).toBe(0);
  const body = FlowResponseSchema.parse(JSON.parse(t.out.join('\n')));
  expect(body.team).toBe('sales');
  expect(body.flow?.historyWeeks).toBe(12);
});

test('report and flow say the module is off, and how to switch it on, where it is', async () => {
  for (const command of ['report', 'flow']) {
    const t = io(DEMO);
    expect(await run([command], t.value)).toBe(1);
    expect(t.err.join('\n')).toMatch(/modules\.reporting/);
    expect(t.out).toEqual([]);
  }
});

function parts(
  config: RangefinderConfig,
  wrap?: (deps: ReturnType<typeof compose>) => ReturnType<typeof compose>,
): CheckParts {
  const made = compose(config, {});
  const deps = wrap ? wrap(made) : made;
  return {
    config,
    configPath: 'config.yaml',
    tracker: () => deps,
    sourceControl: () => deps.sourceControl,
    agent: () => deps.agent,
    notifier: () => deps.notifier,
  };
}

test('with the module off, the check has no reporting section', async () => {
  const report = await checkSetup(parts(loadConfig(DEMO)));
  expect(report.sections.some((section) => section.name === 'reporting')).toBe(false);
});

test('with the module on, the check says what reporting can and cannot reach', async () => {
  const report = await checkSetup(parts(loadConfig(REPORTING)));
  const section = report.sections.find((one) => one.name === 'reporting');
  expect(section?.status).toBe('ok');
  const said = section?.lines.join('\n') ?? '';
  expect(said).toMatch(
    /12 whole weeks of history are read \(reporting\.weeks\); weeks are Monday to Sunday in UTC/,
  );
  expect(said).toMatch(/The history can be read: \d+ slices and \d+ defects/);
  expect(said).toMatch(/Tasks are not in the history/);
  expect(said).toMatch(
    /Deployments cannot be reached: there is no source of them yet, so the five DORA measures say n\/a/,
  );
  expect(said).toMatch(/Open questions and decisions in specifications are read/);
  expect(said).toMatch(/Release decisions, release dates and flags are read/);
  expect(said).toMatch(/Defects are read/);
  expect(said).toMatch(/not targets/);
});

test('the check says which modules are off and what the report then leaves out', async () => {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({ ...base, modules: { ...base.modules, reporting: true } });
  const said =
    (await checkSetup(parts(config))).sections.find((one) => one.name === 'reporting')?.lines.join('\n') ??
    '';
  expect(said).toMatch(/modules\.specify is off, so the report has no open questions/);
  expect(said).toMatch(/modules\.release is off, so the report has no release decisions/);
});

test('the check reports a history that cannot be read as a problem, with what to do', async () => {
  const report = await checkSetup(
    parts(loadConfig(REPORTING), (deps) => ({
      ...deps,
      tracker: new Proxy(deps.tracker, {
        get(target, property) {
          if (property === 'stageHistory') {
            return () => Promise.reject(new PortUnavailableError('tracker', new Error('Jira answered 403')));
          }
          const value = Reflect.get(target, property, target) as unknown;
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }),
    })),
  );
  const section = report.sections.find((one) => one.name === 'reporting');
  expect(section?.status).toBe('problem');
  expect(section?.problems[0]?.message).toMatch(/The history could not be read: Jira answered 403/);
  expect(report.ok).toBe(false);
});

// --- after review ---

test('the check says n/a, never 0, of defects where the tracker reads none', async () => {
  const report = await checkSetup(
    parts(loadConfig(REPORTING), (deps) => ({
      ...deps,
      tracker: new Proxy(deps.tracker, {
        get(target, property) {
          if (property === 'readsDefects') return () => false;
          const value = Reflect.get(target, property, target) as unknown;
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }),
    })),
  );
  const said = report.sections.find((one) => one.name === 'reporting')?.lines.join('\n') ?? '';
  expect(said).toMatch(/Defects cannot be reached: this tracker reads no defects/);
  expect(said).toMatch(/say "n\/a: this tracker reads no defects", never 0/);
  expect(said).not.toMatch(/and \d+ defects that changed/);
});

test('flow says beside each figure what was left out of it, and gets one slice right', () => {
  const lines = formatFlow({
    team: null,
    generatedAt: '2026-11-25T09:00:00.000Z',
    flow: {
      ...sampleFlow(),
      cycleTime: {
        planningToTeamDone: {
          n: 1,
          median: null,
          p85: null,
          why: 'n/a: 1 slice reaching ready for release in the window, and at least 5 are needed.',
          leftOut: null,
        },
        committedToReleased: {
          n: 6,
          median: 9,
          p85: 12,
          why: null,
          leftOut:
            '2 slices left out: their histories show no entry into committed, so there is nowhere to start their clocks.',
        },
      },
    },
    columns: null,
    countBy: 'task',
    dora: [],
    forecast: null,
    queue: [],
    notes: ['3 tickets have in their past "Waiting", a status that is not mapped.'],
    missing: [],
  });
  const text = lines.join('\n');
  expect(text).toContain(
    "The slice's cycle time, committed to released: median 9 days, 85th percentile 12 days, from 6 slices. 2 slices left out: their histories show no entry into committed",
  );
  // What weakens the figures is said with them, at the top of the figures, not after everything else.
  const caveat = lines.findIndex((line) => line.includes('3 tickets have in their past'));
  const throughput = lines.findIndex((line) => line.startsWith('Slices reaching proved'));
  expect(caveat).toBeGreaterThan(-1);
  expect(caveat).toBeLessThan(throughput);
  expect(text).toMatch(/2 not counted: created already at or past proved, so their histories show no entry/);
  expect(text).toMatch(/Read at 2026-11-25 09:00 UTC/);
});

function sampleFlow() {
  const now = new Date('2026-11-25T09:00:00.000Z');
  const made = flowMeasures({
    history: [
      {
        key: 'A-1',
        kind: 'slice',
        owningTeam: null,
        transitions: [{ stage: 'proved', at: '2026-11-17T00:00:00.000Z' }],
      },
      {
        key: 'A-2',
        kind: 'slice',
        owningTeam: null,
        transitions: [{ stage: 'released', at: '2026-11-17T00:00:00.000Z' }],
      },
    ],
    since: historySince(now, 12),
    now,
    limits: { ready: 6, 'in-build': 4, 'in-review': null, handover: null, 'in-testing': 3 },
    countBy: 'task',
    defectsRead: true,
  });
  return made;
}

test('report covers the last whole week unless told otherwise, and says when it was read', async () => {
  const t = io();
  expect(await run(['report'], t.value)).toBe(0);
  const [heading] = t.out;
  const found = /^# Report for every team: (\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})$/.exec(heading ?? '');
  expect(found).not.toBeNull();
  expect(new Date(`${found?.[1]}T00:00:00Z`).getUTCDay()).toBe(1);
  expect(new Date(`${found?.[2]}T00:00:00Z`).getUTCDay()).toBe(0);
  expect(t.out.join('\n')).toMatch(/_Read at \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC\._/);
});

test('report for a team no ticket names says so, with the teams there are', async () => {
  const t = io();
  expect(await run(['report', '--team', 'Claims'], t.value)).toBe(0);
  const text = t.out.join('\n');
  expect(text).toContain('no ticket carries that name');
  expect(text).toContain('there is a team "claims"');
  expect(text).not.toMatch(/Nothing was released|Nothing is being worked on|None found/);
});

test('the check says the day the history is set to begin from, and reads the history from there', async () => {
  const config = RangefinderConfigSchema.parse({
    ...loadConfig(REPORTING),
    reporting: { weeks: 12, historyFrom: '2026-10-26' },
  });
  const said =
    (await checkSetup(parts(config))).sections.find((one) => one.name === 'reporting')?.lines.join('\n') ??
    '';
  expect(said).toMatch(
    /reporting\.historyFrom is 2026-10-26: the history before it is ignored, and the weeks begin on the first Monday on or after it\./,
  );
  const plain =
    (await checkSetup(parts(loadConfig(REPORTING)))).sections
      .find((one) => one.name === 'reporting')
      ?.lines.join('\n') ?? '';
  expect(plain).not.toMatch(/historyFrom/);
});

test('flow says whose rate the forecast is, says "small sample" where it is one, and states the day history begins from', async () => {
  const t = io();
  expect(await run(['flow', '--json'], t.value)).toBe(0);
  const data = FlowResponseSchema.parse(JSON.parse(t.out.join('\n')));
  const few = {
    ...data,
    historyFrom: '2026-10-26',
    forecast: data.forecast === null ? null : { ...data.forecast, released: 4, smallSample: true },
  };
  const text = formatFlow(few).join('\n');
  expect(text).toMatch(/History before 2026-10-26 is ignored \(reporting\.historyFrom/);
  expect(text).toMatch(/Small sample: only 4 slices were released in these \d+ weeks/);
  expect(text).toMatch(/Whose rate: every team's weeks added together\./);
  expect(formatFlow({ ...few, team: 'claims' }).join('\n')).toMatch(
    /Whose rate: the claims team's own weeks\./,
  );
  expect(
    formatFlow({ ...data, forecast: data.forecast && { ...data.forecast, smallSample: false } }).join('\n'),
  ).not.toMatch(/Small sample/);
});

test('report --since D --checkpoint prints the six weeks from the day beside the six before, with the four questions', async () => {
  const t = io();
  expect(await run(['report', '--since', '2026-10-12', '--checkpoint'], t.value)).toBe(0);
  const text = t.out.join('\n');
  expect(text).toMatch(/^# Six-week checkpoint for every team: from 2026-10-12/);
  expect(text).toContain('| Slices reaching proved |');
  expect(text).toContain('Are tickets clearer than they were?');
  expect(text).toContain('Is assembling a deployment quicker?');
  expect(text).toContain('Has the time to finish a slice changed?');
  expect(text).toContain('Is anything worse?');
  expect(text).toMatch(/never per person/);
  expect(text).not.toContain('## 1. Delivered');
});

test('the checkpoint says n/a, and how many weeks have passed, for a day less than six weeks back', async () => {
  const t = io();
  expect(await run(['report', '--since', '2026-11-02', '--checkpoint'], t.value)).toBe(0);
  expect(t.out.join('\n')).toMatch(
    /n\/a: the six weeks from 2026-11-02 end on 2026-12-13, and 3 of the 6 whole weeks have passed/,
  );
});

test('the checkpoint takes a team, and needs a day: refused before anything is read', async () => {
  const claims = io();
  expect(
    await run(['report', '--team', 'claims', '--since', '2026-10-12', '--checkpoint'], claims.value),
  ).toBe(0);
  expect(claims.out.join('\n')).toMatch(/^# Six-week checkpoint for claims: /);
  const none = io();
  expect(await run(['report', '--checkpoint'], none.value)).toBe(5);
  expect(none.err.join('\n')).toMatch(/--checkpoint needs --since <day>/);
  expect(none.out).toEqual([]);
  const bad = io();
  expect(await run(['report', '--since', 'last week', '--checkpoint'], bad.value)).toBe(5);
  expect(bad.err.join('\n')).toMatch(/--since needs a day as YYYY-MM-DD/);
  const future = io();
  expect(await run(['report', '--since', '2026-12-07', '--checkpoint'], future.value)).toBe(5);
});

test('--checkpoint is only for "report"', async () => {
  const t = io();
  expect(await run(['flow', '--checkpoint'], t.value)).not.toBe(0);
});

test('the checkpoint --out writes the file for its owner only, and refuses a place inside a repository', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-checkpoint-'));
  const file = join(dir, 'checkpoint.md');
  const t = io();
  expect(await run(['report', '--since', '2026-10-12', '--checkpoint', '--out', file], t.value)).toBe(0);
  expect(readFileSync(file, 'utf8')).toMatch(/^# Six-week checkpoint/);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  const inside = fileURLToPath(new URL('../../../checkpoint.md', import.meta.url));
  const u = io();
  expect(await run(['report', '--since', '2026-10-12', '--checkpoint', '--out', inside], u.value)).toBe(5);
  expect(existsSync(inside)).toBe(false);
});

test('capitalisation prints where the days went, and --json is the data; it needs the reporting module', async () => {
  const { run: runCli } = await import('./main.js');
  const reporting = fileURLToPath(new URL('../../../config/demo.reporting.yaml', import.meta.url));
  const out: string[] = [];
  const io = {
    out: (l: string) => out.push(l),
    err: () => undefined,
    env: { RANGEFINDER_CONFIG: reporting },
  };
  expect(await runCli(['capitalisation', '--team', '*'], io)).toBe(0);
  expect(out.join('\n')).toContain('days in progress');
  out.length = 0;
  expect(await runCli(['capitalisation', '--team', '*', '--json'], io)).toBe(0);
  expect(JSON.parse(out.join('\n')).capitalisation).not.toBeUndefined();
});
