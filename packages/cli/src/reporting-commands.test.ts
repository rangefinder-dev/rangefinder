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
import { FlowResponseSchema, REPORT_BANNER } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { type CheckParts, checkSetup } from './check.js';
import { type Io, run } from './main.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const REPORTING = fileURLToPath(new URL('../../../config/demo.reporting.yaml', import.meta.url));

function io(config = REPORTING) {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = { out: (l) => out.push(l), err: (l) => err.push(l), env: { RANGEFINDER_CONFIG: config } };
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
        new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10),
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
  expect(text).toMatch(/Slices reaching ready for release each week \(the team's throughput\): [\d, ]+/);
  expect(text).toMatch(/Slices released each week \(the slice's own measure\): [\d, ]+/);
  expect(text).toMatch(
    /The team's cycle time, in build to ready for release: median [\d.]+ days, 85th percentile [\d.]+ days, from \d+ slices/,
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
