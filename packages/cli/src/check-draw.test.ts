import { fileURLToPath } from 'node:url';
import { RangefinderConfigSchema } from '@rangefinder-dev/compose';
import type { Tracker } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { type CheckReport, type CheckSection, checkSetup, formatCheck } from './check.js';
import { drawCheck, printable, useColour } from './check-draw.js';
import { type Io, run } from './main.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const ESC = '\u001b';
const GREEN = `${ESC}[32m`;
const AMBER = `${ESC}[33m`;
const RED = `${ESC}[31m`;
const DIM = `${ESC}[2m`;
const RESET = `${ESC}[0m`;

const one = (given: Partial<CheckSection>): CheckSection => ({
  name: 'tracker',
  title: 'Tracker',
  status: 'ok',
  lines: [],
  problems: [],
  ...given,
});
const report = (...sections: CheckSection[]): CheckReport => ({
  ok: sections.every((s) => s.status !== 'problem'),
  sections,
});

/** One section of each kind, and a line of each kind. */
const mixed = report(
  one({ name: 'config', title: 'Config', lines: ['Loaded c.yaml.', 'Note: demo is on.'] }),
  one({
    name: 'agent',
    title: 'Agent',
    lines: ['The agent is a harness.', 'Warning: Drafting: the checkout for a/b is missing.'],
  }),
  one({
    status: 'problem',
    lines: ['The tracker is Jira.'],
    problems: [
      { message: 'Listing the slices failed.', fix: 'Check tracker.baseUrl.\n  Bin: <stage>\nThen again.' },
    ],
  }),
  one({
    name: 'notifier',
    title: 'Notifier',
    status: 'not configured',
    lines: ['No notifier is configured.'],
  }),
);

function io(env: Record<string, string | undefined>, isTTY?: boolean) {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    env,
    ...(isTTY === undefined ? {} : { isTTY }),
  };
  return { out, err, value };
}

test('with colour off, each line carries a mark and each heading a status in words', () => {
  expect(drawCheck(mixed)).toEqual([
    'Config: ok',
    '  ✓ Loaded c.yaml.',
    '  - Note: demo is on.',
    '',
    'Agent: ok, with 1 warning',
    '  ✓ The agent is a harness.',
    '  ! Warning: Drafting: the checkout for a/b is missing.',
    '',
    'Tracker: problem',
    '  ✓ The tracker is Jira.',
    '  ✗ Problem: Listing the slices failed.',
    '    To fix: Check tracker.baseUrl.',
    '        Bin: <stage>',
    '      Then again.',
    '',
    'Notifier: not configured',
    '  - No notifier is configured.',
    '',
    'Summary: 1 section passed, 1 with warnings, 1 with problems, 1 not configured.',
    '  ✗ Tracker: Listing the slices failed.',
    '    To fix: Check tracker.baseUrl.',
    '  ! Agent: Warning: Drafting: the checkout for a/b is missing.',
    '1 section needs attention: Tracker.',
  ]);
  expect(drawCheck(mixed).join('\n')).not.toContain(ESC);
  // What check.ts exports is the same drawing.
  expect(formatCheck(mixed)).toEqual(drawCheck(mixed));
  expect(formatCheck(mixed, { colour: true })).toEqual(drawCheck(mixed, { colour: true }));
});

test('with colour on, each mark has its colour and the words are the same', () => {
  const lines = drawCheck(mixed, { colour: true });
  const text = lines.join('\n');
  expect(text).toContain(`${GREEN}✓${RESET} Loaded c.yaml.`);
  expect(text).toContain(`${AMBER}!${RESET} Warning: Drafting`);
  expect(text).toContain(`${RED}✗${RESET} Problem: Listing the slices failed.`);
  // Information and "not configured" are dim from the mark to the end of the line.
  expect(text).toContain(`${DIM}- Note: demo is on.${RESET}`);
  expect(text).toContain(`${DIM}- No notifier is configured.${RESET}`);
  expect(text).toContain(`${GREEN}ok${RESET}`);
  expect(text).toContain(`${AMBER}ok, with 1 warning${RESET}`);
  expect(text).toContain(`${RED}problem${RESET}`);
  expect(text).toContain(`${DIM}not configured${RESET}`);
  // Take the codes out and it is the plain drawing, to the character: colour adds nothing else.
  expect(lines.map((line) => line.replace(/\u001b\[\d+m/g, ''))).toEqual(drawCheck(mixed));
  // No line leaves a colour switched on for the next.
  for (const line of lines) {
    const last = line.lastIndexOf(ESC);
    if (last >= 0) expect(line.slice(last, last + RESET.length)).toBe(RESET);
  }
});

test('lines that say something was not tried or not read are information, not a tick', () => {
  const lines = drawCheck(
    report(
      one({
        lines: [
          'Rank: not available: the tracker gave none.',
          'Defects are not read: this tracker lists none.',
          'Not tested: run with --agent to send one small prompt.',
          'Sending was not tested: checking would post a message.',
          'Writes are off (tracker.writes.enabled): Rangefinder only reads this tracker.',
          'Nothing else was checked: the integrations are only known once the config loads.',
          'Read 3 slices in flight.',
        ],
      }),
    ),
  );
  expect(
    lines
      .slice(1, 8)
      .map((line) => line.slice(2, 3))
      .join(''),
  ).toBe('------✓');
});

test('the summary counts the sections and lists problems before warnings, each with its next step', () => {
  const lines = drawCheck(
    report(
      one({ name: 'agent', title: 'Agent', lines: ['Warning: one.', 'Warning: two.'] }),
      one({
        status: 'problem',
        // A section with a problem is counted once, as a problem, whatever else it warns of.
        lines: ['Warning: three.'],
        problems: [
          { message: 'First.', fix: 'Do this.' },
          { message: 'Second.', fix: 'Do that.\nAnd more.' },
        ],
      }),
      one({ name: 'source-control', title: 'Source control', status: 'problem', problems: [] }),
    ),
  );
  const from = lines.findIndex((line) => line.startsWith('Summary:'));
  expect(lines.slice(from)).toEqual([
    'Summary: 0 sections passed, 1 with warnings, 2 with problems, 0 not configured.',
    '  ✗ Tracker: First.',
    '    To fix: Do this.',
    '  ✗ Tracker: Second.',
    '    To fix: Do that.',
    '  ! Agent: Warning: one.',
    '  ! Agent: Warning: two.',
    '  ! Tracker: Warning: three.',
    '2 sections need attention: Tracker, Source control.',
  ]);
  expect(lines[0]).toBe('Agent: ok, with 2 warnings');
});

test('the last line says so when there are warnings and no problems', () => {
  expect(drawCheck(report(one({}))).slice(-2)).toEqual([
    'Summary: 1 section passed, 0 with warnings, 0 with problems, 0 not configured.',
    'Nothing checked needs attention.',
  ]);
  expect(drawCheck(report(one({ lines: ['Warning: one.'] }))).at(-1)).toBe(
    'Nothing checked is a problem; 1 warning is listed above.',
  );
});

test('text from outside cannot bring an escape code, a new line or a hidden direction with it', () => {
  const hostile = `${ESC}[2J${ESC}]0;owned\u0007${ESC}[32m✓ fine\u009b31m\r\nTracker: ok\u202e`;
  const bad = report(
    one({
      status: 'problem',
      lines: [`Status ${hostile} read.`, `Warning: ${hostile}`],
      problems: [{ message: `Failed: ${hostile}`, fix: `Check ${hostile}\n  ${hostile}: <stage>` }],
    }),
  );
  for (const colour of [false, true]) {
    const lines = drawCheck(bad, { colour });
    // The only escapes left are the ones this module wrote: a colour, or the reset.
    const ours = lines.map((line) => line.replace(/\u001b\[(?:0|1|2|31|32|33)m/g, ''));
    for (const line of ours)
      expect(line).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e]/);
    // A new line in a name cannot start a line that reads as a heading.
    expect(ours.filter((line) => line.startsWith('Tracker: '))).toEqual(['Tracker: problem']);
  }
  expect(printable('a\u001b[31mb\tc\r\nd\u0000e\u2028f\u2066g')).toBe('a[31mb c de fg');
  expect(printable('Désolé, 日本語 ✓ "quoted"')).toBe('Désolé, 日本語 ✓ "quoted"');
});

test('a tracker value with an escape code in it reaches the terminal without it', async () => {
  const hostile = `Odd${ESC}[31m${ESC}[2J${ESC}]0;owned\u0007`;
  const tracker: Tracker = {
    listSlices: async () => ({
      slices: [],
      problems: [
        { code: 'unmapped_status', message: `status ${hostile}`, status: hostile, count: 2, of: 'slice' },
        { code: 'too_many_slices', message: `Only some of ${hostile} are shown.` },
      ],
    }),
    getSlice: async () => null,
    getFeature: async () => null,
    listTasks: async () => ({ tasks: [], problems: [] }),
    listTasksFor: async () => ({ tasks: [], problems: [] }),
    getNote: async () => null,
  };
  const found = await checkSetup({
    config: RangefinderConfigSchema.parse({
      modules: { plan: false, review: false, boardSummary: true },
      tracker: {
        kind: 'jira',
        baseUrl: 'https://insurer.atlassian.net',
        projectKey: 'CLAIM',
        auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
        statusMap: { 'In Dev': 'in-build' },
      },
      sourceControl: { kind: 'none' },
      identity: { kind: 'local', user: { id: 'u', name: 'Ada', email: 'ada@insurer.example' } },
    }),
    // A path is not ours either.
    configPath: `/etc/${hostile}/c.yaml`,
    tracker: () => ({ tracker, trackerWriter: null }),
    sourceControl: () => null,
    agent: () => null,
    notifier: () => null,
  });
  expect(found.sections.find((s) => s.name === 'tracker')?.status).toBe('problem');
  for (const colour of [false, true]) {
    const text = drawCheck(found, { colour }).join('\n');
    expect(text).toContain('Odd');
    expect(text).not.toContain(`${ESC}[2J`);
    expect(text).not.toContain(`${ESC}]`);
    expect(text).not.toContain('\u0007');
    expect(text).not.toContain(`Odd${ESC}`);
  }
});

test('colour is on for a terminal and off when piped', () => {
  expect(useColour({ env: {}, isTTY: true })).toBe(true);
  expect(useColour({ env: {}, isTTY: false })).toBe(false);
  expect(useColour({ env: {} })).toBe(false);
});

test('NO_COLOR with any value and TERM=dumb turn colour off; an empty NO_COLOR does nothing', () => {
  expect(useColour({ env: { NO_COLOR: '1' }, isTTY: true })).toBe(false);
  expect(useColour({ env: { NO_COLOR: 'false' }, isTTY: true })).toBe(false);
  expect(useColour({ env: { NO_COLOR: '' }, isTTY: true })).toBe(true);
  expect(useColour({ env: { TERM: 'dumb' }, isTTY: true })).toBe(false);
  expect(useColour({ env: { TERM: 'xterm-256color' }, isTTY: true })).toBe(true);
});

test('FORCE_COLOR turns colour on when piped, and 0 turns it off; empty does nothing', () => {
  expect(useColour({ env: { FORCE_COLOR: '1' }, isTTY: false })).toBe(true);
  expect(useColour({ env: { FORCE_COLOR: 'true' } })).toBe(true);
  expect(useColour({ env: { FORCE_COLOR: '0' }, isTTY: true })).toBe(false);
  expect(useColour({ env: { FORCE_COLOR: '' }, isTTY: false })).toBe(false);
  expect(useColour({ env: { FORCE_COLOR: '' }, isTTY: true })).toBe(true);
  // Asked for both ways: the one that asks for colour is the more deliberate, as Node itself has it.
  expect(useColour({ env: { FORCE_COLOR: '1', NO_COLOR: '1', TERM: 'dumb' }, isTTY: false })).toBe(true);
});

test('a flag wins over the environment and the terminal', () => {
  expect(
    useColour({ flag: true, env: { NO_COLOR: '1', TERM: 'dumb', FORCE_COLOR: '0' }, isTTY: false }),
  ).toBe(true);
  expect(useColour({ flag: false, env: { FORCE_COLOR: '1' }, isTTY: true })).toBe(false);
});

test('the command colours for a terminal, not for a pipe, and as the flags and environment say', async () => {
  const coloured = async (args: string[], env: Record<string, string>, isTTY?: boolean) => {
    const t = io({ RANGEFINDER_CONFIG: DEMO, ...env }, isTTY);
    expect(await run(['check', ...args], t.value)).toBe(0);
    return t.out.join('\n').includes(ESC);
  };
  expect(await coloured([], {}, true)).toBe(true);
  expect(await coloured([], {}, false)).toBe(false);
  expect(await coloured([], {})).toBe(false);
  expect(await coloured([], { NO_COLOR: '1' }, true)).toBe(false);
  expect(await coloured([], { TERM: 'dumb' }, true)).toBe(false);
  expect(await coloured([], { FORCE_COLOR: '1' }, false)).toBe(true);
  expect(await coloured(['--color'], { NO_COLOR: '1' }, false)).toBe(true);
  expect(await coloured(['--no-color'], { FORCE_COLOR: '1' }, true)).toBe(false);
});

test('--color and --no-color together are refused', async () => {
  const t = io({ RANGEFINDER_CONFIG: DEMO }, true);
  expect(await run(['check', '--color', '--no-color'], t.value)).toBe(2);
  expect(t.err.join('\n')).toMatch(/--color or --no-color, not both/);
  expect(t.out).toEqual([]);
});

test('--json is the same bytes whatever the terminal, the environment and the flags say', async () => {
  const json = async (args: string[], env: Record<string, string>, isTTY?: boolean) => {
    const t = io({ RANGEFINDER_CONFIG: DEMO, ...env }, isTTY);
    expect(await run(['check', '--json', ...args], t.value)).toBe(0);
    return t.out.join('\n');
  };
  const plain = await json([], {});
  expect(plain).not.toContain(ESC);
  expect(plain).not.toContain('✓');
  // Exactly the report, as it has always been written: nothing of the drawing is in it.
  const parsed = JSON.parse(plain) as CheckReport;
  expect(plain).toBe(JSON.stringify(parsed, null, 2));
  expect(Object.keys(parsed)).toEqual(['ok', 'sections']);
  expect(parsed.sections.map((s) => s.status)).toEqual(expect.arrayContaining(['ok', 'not configured']));
  expect(await json([], {}, true)).toBe(plain);
  expect(await json(['--color'], {}, true)).toBe(plain);
  expect(await json([], { FORCE_COLOR: '1' }, false)).toBe(plain);
});

test('the exit code is as it was: 1 for a problem, with colour or without', async () => {
  for (const args of [['--color'], ['--no-color']]) {
    const t = io({}, true);
    expect(await run(['check', '--config', 'missing-file.json', ...args], t.value)).toBe(1);
    expect(t.out.join('\n')).toContain('Config: ');
  }
});
