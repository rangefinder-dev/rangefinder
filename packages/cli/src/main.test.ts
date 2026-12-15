import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SlicesResponseSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { type Io, run } from './main.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

function io(env: Record<string, string | undefined> = { RANGEFINDER_CONFIG: DEMO }) {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = { out: (l) => out.push(l), err: (l) => err.push(l), env };
  return { out, err, value };
}

test('slices prints a line per slice', async () => {
  const t = io();
  expect(await run(['slices'], t.value)).toBe(0);
  expect(t.out).toHaveLength(21);
  // The upstream stages are named as they are, and nothing released or closed is listed.
  expect(t.out.some((l) => /^CLAIM-20\s+committed\s/.test(l))).toBe(true);
  expect(t.out.some((l) => /^RENEW-3\s+selected\s/.test(l))).toBe(true);
  expect(t.out.some((l) => /^RENEW-4\s+proposed\s/.test(l))).toBe(true);
  expect(t.out.some((l) => /\s(released|closed)\s/.test(l))).toBe(false);
  expect(t.out.some((l) => /^CLAIM-1\s+in-build\s+1\/4\s+Claim for one item/.test(l))).toBe(true);
});

test('slices --json matches the API shape', async () => {
  const t = io();
  expect(await run(['slices', '--json'], t.value)).toBe(0);
  const body = SlicesResponseSchema.parse(JSON.parse(t.out.join('\n')));
  expect(body.slices.map((s) => s.key)).toEqual([
    'QUOTE-5',
    'QUOTE-3',
    'QUOTE-4',
    'CLAIM-3',
    'CLAIM-4',
    'CLAIM-5',
    'CLAIM-1',
    'CLAIM-2',
    'QUOTE-2',
    'RENEW-1',
    // The sample's spike: listed like any work, in the order of its stage and key.
    'CLAIM-15',
    'CLAIM-20',
    // The sample's sliced feature has two slices: sliced, none promised.
    'ADDON-1',
    'ADDON-2',
    'RENEW-3',
    // And its enabling work.
    'CLAIM-16',
    'END-1',
    'END-2',
    'RENEW-4',
    'OPS-7',
    'RENEW-2',
  ]);
});

test('--config wins over RANGEFINDER_CONFIG', async () => {
  const t = io({ RANGEFINDER_CONFIG: 'nope.json' });
  expect(await run(['slices', '--config', DEMO], t.value)).toBe(0);
});

test('RANGEFINDER_CONFIG is used when --config is absent', async () => {
  const t = io({ RANGEFINDER_CONFIG: 'missing-file.json' });
  expect(await run(['slices'], t.value)).toBe(1);
  expect(t.err.join('\n')).toMatch(/missing-file\.json/);
});

test('bad config exits 1 naming the field', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-')), 'c.json');
  writeFileSync(path, JSON.stringify({ tracker: { kind: 'trello' } }));
  const t = io({});
  expect(await run(['slices', '--config', path], t.value)).toBe(1);
  expect(t.err.join('\n')).toMatch(/tracker\.kind/);
  expect(t.out).toEqual([]);
});

test('slices prints tracker problems on stderr, leaving stdout clean', async () => {
  const { formatSlices } = await import('./main.js');
  const lines = formatSlices({
    slices: [],
    problems: [{ code: 'unmapped_status', message: '2 slices are hidden: status "In UAT" is not mapped.' }],
  });
  expect(lines.out).toEqual(['No slices in flight']);
  expect(lines.err).toEqual(['Warning: 2 slices are hidden: status "In UAT" is not mapped.']);
});

test('slices says which items are a spike or enabling work, and that the ready conditions do not apply to them', async () => {
  const t = io();
  expect(await run(['slices', '--team', '*'], t.value)).toBe(0);
  const line = (key: string) => t.out.find((one) => one.startsWith(`${key} `)) ?? '';
  expect(line('CLAIM-15')).toMatch(/ {2}\(spike: the ready conditions do not apply\)$/);
  expect(line('CLAIM-16')).toMatch(/ {2}\(enabling work: the ready conditions do not apply\)$/);
  expect(line('CLAIM-1')).not.toMatch(/do not apply/);
});

test('slices against Jira without credentials exits 1 naming the variable', async () => {
  const example = fileURLToPath(new URL('../../../config/example.jira.yaml', import.meta.url));
  const t = io({ RANGEFINDER_JIRA_EMAIL: 'bot@example.com' });
  expect(await run(['slices', '--config', example], t.value)).toBe(1);
  expect(t.err.join('\n')).toMatch(/RANGEFINDER_JIRA_TOKEN/);
});

test('an unreachable tracker says why, so the person at the terminal can fix it', async () => {
  const { describeUnavailable } = await import('./main.js');
  const { PortUnavailableError } = await import('@rangefinder-dev/ports');
  expect(describeUnavailable(new PortUnavailableError('tracker', new Error('Jira answered 401')))).toBe(
    'The tracker could not be reached: Jira answered 401',
  );
  expect(describeUnavailable(new PortUnavailableError('tracker'))).toBe('The tracker could not be reached.');
});

test('board prints the morning summary, headline first', async () => {
  const t = io();
  expect(await run(['board'], t.value)).toBe(0);
  expect(t.out.join('\n')).toMatch(/Walk the board/);
  expect(t.out.join('\n').split('\n').length).toBeLessThan(40);
});

test('board --json prints the summary as data', async () => {
  const t = io();
  expect(await run(['board', '--json'], t.value)).toBe(0);
  expect(JSON.parse(t.out.join('\n')).summary.columns).toHaveLength(3);
});

test('board --send with no notifier configured exits 1 and says what to set', async () => {
  const t = io();
  expect(await run(['board', '--send'], t.value)).toBe(1);
  expect(t.err.join('\n')).toMatch(/notifier/);
});

test('slices says so when there are none', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-')), 'c.json');
  writeFileSync(
    path,
    JSON.stringify({
      modules: { plan: false, review: false, boardSummary: false },
      tracker: { kind: 'memory' },
      identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
      defaultTeam: 'nobody',
    }),
  );
  const t = io({});
  expect(await run(['slices', '--config', path], t.value)).toBe(0);
  // Another team's slices are not listed; a slice with no owning team still is, so it cannot vanish.
  expect(t.out).toHaveLength(1);
  expect(t.out[0]).toMatch(/^OPS-7 /);
  const j = io({});
  expect(await run(['slices', '--json', '--config', path], j.value)).toBe(0);
  const listed = JSON.parse(j.out.join('\n')) as { slices: Array<{ key: string }>; problems: unknown[] };
  expect(listed.slices.map((x) => x.key)).toEqual(['OPS-7']);
  expect(listed.problems).toEqual([]);
});

test('unknown command exits 2 with usage', async () => {
  const t = io();
  expect(await run(['frobnicate'], t.value)).toBe(2);
  expect(t.err.join('\n')).toMatch(/Usage: rangefinder/);
});

test('unknown flag exits 2 with usage', async () => {
  const t = io();
  expect(await run(['slices', '--nope'], t.value)).toBe(2);
  expect(t.err.join('\n')).toMatch(/Usage: rangefinder/);
});

test('no command prints usage and exits 2', async () => {
  const t = io();
  expect(await run([], t.value)).toBe(2);
});

test('--help exits 0 with usage on stdout; --version prints a version', async () => {
  const h = io();
  expect(await run(['--help'], h.value)).toBe(0);
  expect(h.out.join('\n')).toMatch(/Usage: rangefinder/);
  const v = io();
  expect(await run(['--version'], v.value)).toBe(0);
  expect(v.out[0]).toMatch(/^\d+\.\d+\.\d+/);
});

test('--version prints the version the image was built as', async () => {
  const t = io({ RANGEFINDER_VERSION: '1.2.3+abc1234' });
  expect(await run(['--version'], t.value)).toBe(0);
  expect(t.out).toEqual(['1.2.3+abc1234']);
});

test('serve needs an explicit config and never falls back to the demo', async () => {
  const t = io({});
  expect(await run(['serve'], t.value)).toBe(1);
  expect(t.err.join('\n')).toMatch(/--config, RANGEFINDER_CONFIG or RANGEFINDER_CONFIG_YAML/);
});

test('slices still falls back to the demo config, but says so', async () => {
  const t = io({});
  const cwd = process.cwd();
  process.chdir(fileURLToPath(new URL('../../..', import.meta.url)));
  try {
    expect(await run(['slices'], t.value)).toBe(0);
    expect(t.err.join('\n')).toMatch(/demo/i);
  } finally {
    process.chdir(cwd);
  }
});

test('serve with a missing static directory exits 1 naming RANGEFINDER_STATIC_DIR', async () => {
  const t = io({ RANGEFINDER_CONFIG: DEMO, RANGEFINDER_STATIC_DIR: '/tmp/rangefinder-does-not-exist' });
  expect(await run(['serve'], t.value)).toBe(1);
  expect(t.err.join('\n')).toMatch(/RANGEFINDER_STATIC_DIR/);
});

test('serve on a busy port exits 4 with one plain line', async () => {
  const { createServer } = await import('node:net');
  const blocker = createServer().listen(0, '127.0.0.1');
  await new Promise((r) => blocker.once('listening', r));
  const port = (blocker.address() as { port: number }).port;
  const path = join(mkdtempSync(join(tmpdir(), 'rf-')), 'c.json');
  writeFileSync(
    path,
    JSON.stringify({
      server: { host: '127.0.0.1', port },
      modules: { plan: false, review: false, boardSummary: false },
      tracker: { kind: 'memory' },
      identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
      defaultTeam: null,
    }),
  );
  const t = io({});
  try {
    expect(await run(['serve', '--config', path], t.value)).toBe(4);
    expect(t.err).toHaveLength(1);
    expect(t.err[0]).toMatch(new RegExp(`port ${port} .*already in use`));
  } finally {
    blocker.close();
  }
});

test('serve refuses an unsafe configuration with exit 1', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-')), 'c.json');
  writeFileSync(
    path,
    JSON.stringify({
      server: { host: '0.0.0.0', port: 4400 },
      modules: { plan: false, review: false, boardSummary: false },
      tracker: { kind: 'memory' },
      identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
      defaultTeam: null,
    }),
  );
  const t = io({});
  expect(await run(['serve', '--config', path], t.value)).toBe(1);
  expect(t.err.join('\n')).toMatch(/local identity/);
});

test('--team chooses the team for slices and the board; "*" is every team', async () => {
  const lines = async (argv: string[]) => {
    const t = io({});
    expect(await run(argv, t.value)).toBe(0);
    return t.out;
  };
  const all = await lines(['slices', '--team', '*']);
  const sales = await lines(['slices', '--team', 'sales']);
  const claims = await lines(['slices', '--team', 'claims']);
  expect(sales.some((l) => l.startsWith('QUOTE-2'))).toBe(true);
  expect(claims.some((l) => l.startsWith('QUOTE-2'))).toBe(false);
  // A slice with no owning team belongs to neither team's own work, but is shown to both so it cannot vanish.
  const unowned = (rows: string[]) => rows.filter((l) => l.startsWith('OPS-7'));
  expect(unowned(sales)).toHaveLength(1);
  expect(unowned(claims)).toHaveLength(1);
  expect(unowned(all)).toHaveLength(1);
  const nobody = await lines(['slices', '--team', 'nobody']);
  expect(nobody).toHaveLength(1);
  expect(nobody[0]).toMatch(/^OPS-7 /);

  const board = JSON.parse((await lines(['board', '--json', '--team', 'sales'])).join('\n'));
  const everyone = JSON.parse((await lines(['board', '--json', '--team', '*'])).join('\n'));
  const count = (b: { summary: { columns: Array<{ count: number }> } }) =>
    b.summary.columns.reduce((sum, c) => sum + c.count, 0);
  expect(count(board)).toBeLessThan(count(everyone));
});

test('a team name that could not be one is a usage error', async () => {
  const t = io({});
  expect(await run(['slices', '--team', ''], t.value)).toBe(2);
  expect(t.err.join('\n')).toMatch(/team/);
});

const INLINE = [
  'modules: { plan: false, review: false, boardSummary: true }',
  'tracker: { kind: memory }',
  'identity: { kind: local, user: { id: demo, name: Demo User, email: demo@example.com } }',
  'sourceControl: { kind: memory }',
  'demo: true',
].join('\n');

test('RANGEFINDER_CONFIG_YAML holds the config itself, and wins over RANGEFINDER_CONFIG', async () => {
  // As in the container image, where RANGEFINDER_CONFIG always names the demo file.
  const t = io({ RANGEFINDER_CONFIG_YAML: INLINE, RANGEFINDER_CONFIG: 'missing-file.json' });
  expect(await run(['slices'], t.value)).toBe(0);
  expect(t.err.join('\n')).not.toMatch(/missing-file|No config given/);
  expect(t.out.join('\n')).toMatch(/CLAIM-1/);
});

test('--config still wins over RANGEFINDER_CONFIG_YAML', async () => {
  const t = io({ RANGEFINDER_CONFIG_YAML: 'not: [valid' });
  expect(await run(['slices', '--config', DEMO], t.value)).toBe(0);
});

test('an empty RANGEFINDER_CONFIG_YAML is as if it were not set', async () => {
  const t = io({ RANGEFINDER_CONFIG_YAML: '  \n', RANGEFINDER_CONFIG: 'missing-file.json' });
  expect(await run(['slices'], t.value)).toBe(1);
  expect(t.err.join('\n')).toMatch(/missing-file\.json/);
});

test('a bad RANGEFINDER_CONFIG_YAML names the variable and the field, never the text', async () => {
  const bad = io({ RANGEFINDER_CONFIG_YAML: `${INLINE}\nserver: { port: secret-looking-value }` });
  expect(await run(['slices'], bad.value)).toBe(1);
  const said = bad.err.join('\n');
  expect(said).toMatch(/RANGEFINDER_CONFIG_YAML/);
  expect(said).toMatch(/server\.port/);
  expect(said).not.toMatch(/secret-looking-value/);
  const broken = io({ RANGEFINDER_CONFIG_YAML: 'tracker: [unclosed' });
  expect(await run(['slices'], broken.value)).toBe(1);
  expect(broken.err.join('\n')).toMatch(/RANGEFINDER_CONFIG_YAML is not valid YAML/);
});

test('serve accepts RANGEFINDER_CONFIG_YAML as its explicit config', async () => {
  // A port that cannot be listened on: the config was read and accepted, and starting is what failed.
  const t = io({ RANGEFINDER_CONFIG_YAML: `${INLINE}\nserver: { host: 203.0.113.1, port: 4400 }` });
  expect(await run(['serve'], t.value)).not.toBe(0);
  expect(t.err.join('\n')).not.toMatch(/No config given|is invalid/);
  expect(t.err.join('\n')).toMatch(/203\.0\.113\.1/);
});
