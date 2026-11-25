import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { InMemoryTracker, InMemoryTrackerWriter, sampleData } from '@rangefinder-dev/adapter-memory';
import {
  ConfigError,
  compose,
  type Deps,
  loadConfig,
  RangefinderConfigSchema,
} from '@rangefinder-dev/compose';
import { readEvidence } from '@rangefinder-dev/release';
import { readGateLog } from '@rangefinder-dev/server';
import { expect, test } from 'vitest';
import { type Io, run } from './main.js';
import { InputError } from './plan-commands.js';
import {
  evidenceReportCommand,
  evidenceShowCommand,
  releasePackCommand,
  releaseShowCommand,
} from './release-commands.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'rf-release-cli-'));
const file = (name: string, text: string | Uint8Array): string => {
  const path = join(dir, name);
  writeFileSync(path, text);
  return path;
};

function deps(over: Record<string, unknown> = {}): Deps {
  const base = loadConfig(DEMO);
  return compose(
    RangefinderConfigSchema.parse({
      ...base,
      modules: { ...base.modules, release: true },
      release: { flagLevel: 'gradual' },
      ...over,
    }),
    {},
  );
}

const junit = file(
  'junit.xml',
  `<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="claim status">
    <testcase classname="status.test.ts" name="[CLAIM-1-E1] shows the status"/>
    <testcase classname="status.test.ts" name="[CLAIM-1-E2] approves a small claim"><failure message="no"/></testcase>
    <testcase classname="status.test.ts" name="[CLAIM-1-E9] something the slice does not have"/>
    <testcase classname="other.test.ts" name="rounds totals"/>
    <testcase classname="other.test.ts" name="&lt;script&gt;alert(1)&lt;/script&gt;"/>
  </testsuite>
</testsuites>`,
);
/** The module on, over the plain sample: a slice with two examples and nothing recorded for it yet. */
function clean(): Deps {
  const d = deps();
  const tracker = new InMemoryTracker(sampleData());
  d.tracker = tracker;
  d.trackerWriter = new InMemoryTrackerWriter(tracker);
  return d;
}
const report = (d: Deps, over: Record<string, unknown> = {}) =>
  evidenceReportCommand(d, {
    slice: 'CLAIM-1',
    junit: [junit],
    environment: 'pre-production',
    flag: 'on',
    commit: 'ABCDEF1234',
    ...over,
  });

test('evidence report reads JUnit, links tests to examples by their tag, and keeps the evidence on the slice', async () => {
  const d = clean();
  const lines = await report(d);
  const out = lines.out.join('\n');
  expect(out).toMatch(
    /CLAIM-1: evidence recorded for pre-production, with the flag on, from 1 file \(5 tests\)/,
  );
  expect(out).toMatch(/CLAIM-1-E1\s+passed/);
  expect(out).toMatch(/CLAIM-1-E2\s+failed/);
  // Tests tagged with no example are counted and said, not guessed at.
  expect(out).toMatch(/3 tests name no example of the slice \(0 of them failed\)/);
  // A test tagged with an example the slice does not have is reported.
  expect(lines.err.join('\n')).toMatch(/names an example the slice does not have: CLAIM-1-E9/);
  // Nothing of a test's own name is printed or kept.
  expect(`${out}${lines.err.join('\n')}`).not.toMatch(/script|rounds totals/);

  const kept = await readEvidence(d.tracker, 'CLAIM-1');
  expect(kept?.entries.map((e) => [e.exampleId, e.result, e.kind, e.environment, e.flag, e.commit])).toEqual([
    ['CLAIM-1-E1', 'passed', 'automated', 'pre-production', 'on', 'abcdef1234'],
    ['CLAIM-1-E2', 'failed', 'automated', 'pre-production', 'on', 'abcdef1234'],
  ]);
  expect(JSON.stringify(kept)).not.toMatch(/script|rounds/);
  expect((await readGateLog(d, 'CLAIM-1'))[0]).toMatchObject({
    by: 'an automated run',
    what: 'Evidence from a run in pre-production with the flag on, commit abcdef1: 1 example passed, 1 failed',
  });
});

test('several runs merge by example and environment: the newest wins', async () => {
  const d = clean();
  await report(d);
  const fixed = file(
    'fixed.xml',
    '<testsuite><testcase name="[CLAIM-1-E2] approves a small claim"/></testsuite>',
  );
  await report(d, { junit: [fixed] });
  await report(d, { junit: [fixed], environment: 'test', flag: undefined });
  const kept = await readEvidence(d.tracker, 'CLAIM-1');
  expect(kept?.entries.map((e) => [e.exampleId, e.environment, e.flag, e.result]).sort()).toEqual([
    ['CLAIM-1-E1', 'pre-production', 'on', 'passed'],
    ['CLAIM-1-E2', 'pre-production', 'on', 'passed'],
    ['CLAIM-1-E2', 'test', 'n/a', 'passed'],
  ]);
  expect(kept?.history).toHaveLength(1);
  expect(kept?.runs).toHaveLength(3);
});

test('a run with the flag off records how the rest of the system did', async () => {
  const d = clean();
  const lines = await report(d, { flag: 'off' });
  expect(lines.out.join('\n')).toMatch(
    /With the flag off, the tests naming no example of the slice passed: recorded as a pass of the system/,
  );
  expect((await readEvidence(d.tracker, 'CLAIM-1'))?.system).toEqual([
    expect.objectContaining({ flag: 'off', result: 'passed', kind: 'automated', tests: 3, failed: 0 }),
  ]);
});

test('hostile or broken JUnit is refused with a short reason, and nothing is written', async () => {
  const d = clean();
  const cases: Array<[string, string | Uint8Array, RegExp]> = [
    [
      'bomb.xml',
      '<!DOCTYPE x [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;&a;">]><testsuite><testcase name="&b;"/></testsuite>',
      /document type/,
    ],
    [
      'xxe.xml',
      '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><testsuite><testcase name="&e;"/></testsuite>',
      /document type/,
    ],
    ['deep.xml', `${'<testsuite>'.repeat(100)}${'</testsuite>'.repeat(100)}`, /nested too deeply/],
    ['broken.xml', '<testsuite><testcase name="a">', /not well-formed/],
    ['empty.xml', '<testsuite></testsuite>', /no test case/],
    ['utf7.xml', '<?xml version="1.0" encoding="UTF-7"?><testsuite/>', /encoding/],
    ['binary.xml', new Uint8Array([0x3c, 0xff, 0xfe, 0x00]), /encoding/],
  ];
  for (const [name, text, reason] of cases) {
    await expect(report(d, { junit: [file(name, text)] })).rejects.toThrow(reason);
  }
  await expect(report(d, { junit: [join(dir, 'missing.xml')] })).rejects.toBeInstanceOf(InputError);
  await expect(report(d, { junit: [dir] })).rejects.toBeInstanceOf(InputError);
  await expect(report(d, { junit: [] })).rejects.toBeInstanceOf(InputError);
  expect(await readEvidence(d.tracker, 'CLAIM-1')).toBeNull();
});

test('what the run says of itself is checked before anything is read or written', async () => {
  const d = clean();
  await expect(report(d, { environment: 'staging' })).rejects.toThrow(/release\.environments/);
  await expect(report(d, { commit: 'not a commit' })).rejects.toThrow(/--commit/);
  await expect(report(d, { runUrl: 'javascript:alert(1)' })).rejects.toThrow(/--run-url/);
  await expect(report(d, { runUrl: 'http://ci.example/run/1' })).rejects.toThrow(/--run-url/);
  await expect(report(d, { slice: 'NOPE-1' })).rejects.toBeInstanceOf(InputError);
  expect(await readEvidence(d.tracker, 'CLAIM-1')).toBeNull();
  const ok = await report(d, { runUrl: 'https://ci.example/run/1' });
  expect(ok.out.length).toBeGreaterThan(0);
  expect((await readEvidence(d.tracker, 'CLAIM-1'))?.entries[0]?.runUrl).toBe('https://ci.example/run/1');
});

test('it writes only with the module on and tracker writes on', async () => {
  const off = compose(loadConfig(DEMO), {});
  await expect(report(off)).rejects.toBeInstanceOf(ConfigError);
  const readOnly = clean();
  readOnly.trackerWriter = null;
  await expect(report(readOnly)).rejects.toThrow(/Writing to the tracker is switched off/);
});

test('evidence show prints the examples against the environments, the flag, and whether the slice is proved', async () => {
  const lines = await evidenceShowCommand(deps(), 'CLAIM-1', { json: false });
  const out = lines.out.join('\n');
  expect(out).toMatch(/CLAIM-1-E1\s+passed\s+passed\s+passed/);
  expect(out).toMatch(/Proved in production/);
  expect(out).toMatch(
    /Flag \(gradual, recorded\): on for a group \(Pilot: 200 policy holders in the north-west\)/,
  );
  expect(out).toMatch(/Dark: CLAIM-11, CLAIM-12, CLAIM-13, CLAIM-14/);
  const json = await evidenceShowCommand(deps(), 'CLAIM-1', { json: true });
  expect(JSON.parse(json.out.join('\n')).proved.state).toBe('proved');
});

test("release show prints the three groups, by the release's name or its id", async () => {
  for (const version of ['2026.11', 'rel-2026-11']) {
    const out = (await releaseShowCommand(deps(), version, { json: false })).out.join('\n');
    expect(out).toMatch(/Release 2026\.11/);
    expect(out).toMatch(/Proved and ready \(1\)\n {2}CLAIM-1 /);
    expect(out).toMatch(/Dark and safe to ship \(2\)/);
    expect(out).toMatch(
      /Merged but neither \(1\)\n {2}QUOTE-4 .*\n {4}Not dark, and not proved in production/,
    );
    expect(out).toMatch(/No decision is recorded/);
  }
  await expect(releaseShowCommand(deps(), 'no such release', { json: false })).rejects.toBeInstanceOf(
    InputError,
  );
});

test('release pack prints the three documents, or writes them to a directory outside any repository', async () => {
  const printed = (await releasePackCommand(deps(), '2026.11', {})).out.join('\n');
  expect(printed).toMatch(/# Technical change log: 2026\.11/);
  expect(printed).toMatch(/# Release notes: 2026\.11/);
  expect(printed).toMatch(/# Test summary: 2026\.11/);
  const out = join(dir, 'pack');
  const written = await releasePackCommand(deps(), '2026.11', { out });
  expect(written.writeFailed).toBe(false);
  for (const name of ['change-log.md', 'release-notes.md', 'test-summary.md']) {
    expect(readFileSync(join(out, name), 'utf8')).toMatch(/2026\.11/);
  }
  expect(written.err.join('\n')).toMatch(/Pack [0-9a-f]{12}/);
  // Inside a checkout the documents could be committed by one `git add`: refused.
  const repo = join(dir, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  const refused = await releasePackCommand(deps(), '2026.11', { out: join(repo, 'pack') });
  expect(refused.writeFailed).toBe(true);
  expect(existsSync(join(repo, 'pack'))).toBe(false);
});

function io(env: Record<string, string | undefined>) {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = { out: (l) => out.push(l), err: (l) => err.push(l), env };
  return { out, err, value };
}
const releaseConfig = file(
  'release.yaml',
  `${readFileSync(DEMO, 'utf8').replace('boardSummary: true', 'boardSummary: true\n  release: true')}\nrelease:\n  flagLevel: gradual\n`,
);

test('from the command line: the commands, their arguments and their exit codes', async () => {
  const env = { RANGEFINDER_CONFIG: releaseConfig };
  const ok = io(env);
  expect(
    await run(
      [
        'evidence',
        'report',
        '--slice',
        'CLAIM-2',
        '--junit',
        junit,
        '--environment',
        'test',
        '--flag',
        'on',
        '--commit',
        'abcdef1',
      ],
      ok.value,
    ),
  ).toBe(0);
  expect(ok.out.join('\n')).toMatch(/CLAIM-2: evidence recorded for test/);
  // Several files after one --junit, as a shell glob gives them.
  const many = io(env);
  expect(
    await run(
      ['evidence', 'report', '--slice', 'CLAIM-2', '--environment', 'test', '--junit', junit, junit],
      many.value,
    ),
  ).toBe(0);
  expect(many.out.join('\n')).toMatch(/from 2 files/);

  const usage: string[][] = [
    ['evidence'],
    ['evidence', 'report', '--junit', junit, '--environment', 'test'],
    ['evidence', 'report', '--slice', 'CLAIM-2', '--environment', 'test'],
    ['evidence', 'report', '--slice', 'CLAIM-2', '--junit', junit],
    [
      'evidence',
      'report',
      '--slice',
      'CLAIM-2',
      '--junit',
      junit,
      '--environment',
      'test',
      '--flag',
      'maybe',
    ],
    ['evidence', 'show'],
    ['release'],
    ['release', 'show'],
    ['release', 'approve', '2026.11'],
  ];
  for (const argv of usage) expect(await run(argv, io(env).value), argv.join(' ')).toBe(2);

  expect(await run(['evidence', 'show', 'CLAIM-1'], io(env).value)).toBe(0);
  expect(await run(['evidence', 'show', 'NOPE-1'], io(env).value)).toBe(5);
  expect(await run(['release', 'show', '2026.11'], io(env).value)).toBe(0);
  expect(await run(['release', 'show', 'nope'], io(env).value)).toBe(5);
  expect(await run(['release', 'pack', '2026.11'], io(env).value)).toBe(0);
  // With the module off, each says so and is a matter of configuration.
  const off = io({ RANGEFINDER_CONFIG: DEMO });
  expect(await run(['release', 'show', '2026.11'], off.value)).toBe(1);
  expect(off.err.join('\n')).toMatch(/modules\.release/);
  expect(
    await run(
      ['evidence', 'report', '--slice', 'CLAIM-2', '--junit', junit, '--environment', 'test'],
      io({ RANGEFINDER_CONFIG: DEMO }).value,
    ),
  ).toBe(1);
});
