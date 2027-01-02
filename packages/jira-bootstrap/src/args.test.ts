import { expect, test } from 'vitest';
import { parseArgs } from './args.js';

const base = ['--site', 'https://example.atlassian.net', '--project', 'RF'];

test('the defaults: a dry run, the bootstrap variable names, the config on stdout', () => {
  const parsed = parseArgs(base);
  expect(parsed).toMatchObject({
    ok: true,
    args: {
      site: 'https://example.atlassian.net',
      project: 'RF',
      apply: false,
      sampleIssues: false,
      configOut: null,
      emailEnv: 'JIRA_BOOTSTRAP_EMAIL',
      tokenEnv: 'JIRA_BOOTSTRAP_TOKEN',
      teams: [],
      versions: [],
    },
  });
});

test('--team and --version repeat, and the flags are read', () => {
  const parsed = parseArgs([
    ...base,
    '--apply',
    '--sample-issues',
    '--team',
    'Platform',
    '--team',
    'Claims',
    '--version',
    'v1',
    '--version',
    'v2',
    '--config-out',
    'out.yaml',
    '--email-env',
    'MY_EMAIL',
    '--token-env',
    'MY_TOKEN',
  ]);
  expect(parsed).toMatchObject({
    ok: true,
    args: {
      apply: true,
      sampleIssues: true,
      teams: ['Platform', 'Claims'],
      versions: ['v1', 'v2'],
      configOut: 'out.yaml',
      emailEnv: 'MY_EMAIL',
      tokenEnv: 'MY_TOKEN',
    },
  });
});

test.each([
  [['--project', 'RF'], /--site/],
  [['--site', 'https://example.atlassian.net'], /--project/],
  [['--site', 'http://example.atlassian.net', '--project', 'RF'], /https/],
  [['--site', 'https://example.atlassian.net/wiki', '--project', 'RF'], /no path/],
  [['--site', 'https://u:p@example.atlassian.net', '--project', 'RF'], /credentials/],
  [[...base, '--project', 'rf'], /project key/],
  [[...base, '--token-env', 'not a name'], /environment variable/],
  [[...base, '--token-env', 'abc-123-secret-value!'], /environment variable/],
  [[...base, '--wat'], /--wat/],
  [[...base, '--team'], /--team/],
  [[...base, '--team', ''], /--team/],
])('a bad command line is refused with a reason: %j', (argv, reason) => {
  const parsed = parseArgs(argv as string[]);
  expect(parsed.ok).toBe(false);
  if (!parsed.ok) expect(parsed.problem).toMatch(reason);
});

test('a secret pasted where a variable name belongs is not repeated in the refusal', () => {
  const parsed = parseArgs([...base, '--token-env', 'ATATT3xFfGF0-secret/value']);
  expect(parsed.ok).toBe(false);
  if (!parsed.ok) expect(parsed.problem).not.toContain('ATATT3x');
});

test("the mapping is the book's unless told otherwise, and only the two known ones are accepted", () => {
  const plain = ['--site', 'https://example.atlassian.net', '--project', 'RF'];
  expect(parseArgs(plain)).toMatchObject({ ok: true, args: { mapping: 'slice-epic' } });
  expect(parseArgs([...plain, '--mapping', 'feature-epic'])).toMatchObject({
    ok: true,
    args: { mapping: 'feature-epic' },
  });
  expect(parseArgs([...plain, '--mapping', 'feature-link'])).toMatchObject({
    ok: true,
    args: { mapping: 'feature-link' },
  });
  expect(parseArgs([...plain, '--mapping', 'epics'])).toMatchObject({
    ok: false,
    problem: expect.stringMatching(/--mapping/),
  });
  expect(parseArgs([...plain, '--mapping'])).toMatchObject({ ok: false });
});
