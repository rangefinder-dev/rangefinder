import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  InMemorySourceControl,
  InMemoryTracker,
  sampleData,
  sampleSourceControl,
} from '@rangefinder-dev/adapter-memory';
import { ConfigError, type RangefinderConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { PortUnavailableError, type SourceControl, type Tracker } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { type CheckParts, type CheckReport, checkSetup, formatCheck } from './check.js';
import { type Io, run } from './main.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const SECRET_TOKEN = 'ghp_SECRETtokenVALUE123';
const SECRET_EMAIL = 'bot@insurer.example';
const SECRET_HOOK = 'https://hooks.example/services/T000/B000/secretpath';

const jira = {
  kind: 'jira',
  baseUrl: 'https://insurer.atlassian.net',
  projectKey: 'CLAIM',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap: { 'In Dev': 'in-build' },
};
const github = (repos: string[] = sampleSourceControl().repos.map((r) => r.repo)) => ({
  kind: 'github',
  tokenEnv: 'GH_TOKEN',
  repos,
});

function config(overrides: Record<string, unknown> = {}): RangefinderConfig {
  return RangefinderConfigSchema.parse({
    modules: { plan: true, review: true, boardSummary: true },
    tracker: jira,
    sourceControl: github(),
    identity: { kind: 'local', user: { id: 'u', name: 'Ada Lovelace', email: 'ada@insurer.example' } },
    ...overrides,
  });
}

function parts(given: RangefinderConfig, overrides: Partial<CheckParts> = {}): CheckParts {
  const tracker = new InMemoryTracker(sampleData());
  return {
    config: given,
    configPath: '/etc/rangefinder/config.yaml',
    tracker: () => ({ tracker, trackerWriter: null }),
    sourceControl: () => new InMemorySourceControl(sampleSourceControl()),
    agent: () => null,
    notifier: () => null,
    ...overrides,
  };
}

const section = (report: CheckReport, name: string) => {
  const found = report.sections.find((s) => s.name === name);
  if (!found) throw new Error(`no section ${name}`);
  return found;
};
const words = (report: CheckReport) => formatCheck(report).join('\n');
const down = (port: 'tracker' | 'source-control', cause: string) =>
  new PortUnavailableError(port, new Error(cause));

function io(env: Record<string, string | undefined> = { RANGEFINDER_CONFIG: DEMO }) {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = { out: (l) => out.push(l), err: (l) => err.push(l), env };
  return { out, err, value };
}

test('a working setup is ok in every configured section, in a fixed order', async () => {
  const report = await checkSetup(parts(config()));
  expect(report.sections.map((s) => s.name)).toEqual([
    'config',
    'tracker',
    'source-control',
    'agent',
    'notifier',
    'identity',
  ]);
  expect(report.sections.map((s) => s.status)).toEqual([
    'ok',
    'ok',
    'ok',
    'not configured',
    'not configured',
    'ok',
  ]);
  expect(report.ok).toBe(true);
});

test('config says which file was loaded and which modules are on', async () => {
  const text = words(
    await checkSetup(parts(config({ modules: { plan: true, review: true, boardSummary: false } }))),
  );
  expect(text).toContain('/etc/rangefinder/config.yaml');
  expect(text).toMatch(/Modules on: plan, review/);
  expect(text).toMatch(/modules\.boardSummary is off.*Walk the board tab is hidden/);
});

test('config points out a plan module that cannot write', async () => {
  const off = await checkSetup(parts(config()));
  expect(words(off)).toMatch(/plans can be read but not submitted or approved/);
  const on = await checkSetup(parts(config({ tracker: { ...jira, writes: { enabled: true } } })));
  expect(words(on)).not.toMatch(/plans can be read but not submitted/);
  // Pointing something out is not a failure.
  expect(section(off, 'config').status).toBe('ok');
});

test('config points out a review module with no source control', async () => {
  // The config file refuses this pairing, so it is put together by hand here.
  const given = { ...config(), sourceControl: { kind: 'none' as const } };
  const report = await checkSetup(parts(given, { sourceControl: () => null }));
  expect(words(report)).toMatch(/modules\.review is on but there is no source control/);
  expect(section(report, 'source-control').status).toBe('not configured');
});

test('the tracker section counts slices and features and says comments can be read', async () => {
  const data = sampleData();
  const report = await checkSetup(parts(config()));
  const tracker = section(report, 'tracker');
  const features = new Set(data.slices.flatMap((s) => (s.featureKey ? [s.featureKey] : []))).size;
  expect(tracker.lines.join('\n')).toMatch(/Read \d+ slices? in flight, across \d+ features?/);
  expect(tracker.lines.join('\n')).toContain(`across ${features} feature`);
  expect(tracker.lines.join('\n')).toMatch(/can read comments/);
});

test('the tracker section reports every problem the tracker reported, and is then a problem', async () => {
  const stub: Tracker = {
    ...stubTracker(),
    listSlices: async () => ({
      slices: [],
      problems: [
        {
          code: 'unmapped_status',
          message: '2 slices are hidden: status "In UAT" is not mapped to a stage.',
        },
        { code: 'too_many_slices', message: 'Only the first 500 slices are shown.' },
      ],
    }),
  };
  const report = await checkSetup(
    parts(config(), { tracker: () => ({ tracker: stub, trackerWriter: null }) }),
  );
  const tracker = section(report, 'tracker');
  expect(tracker.status).toBe('problem');
  expect(tracker.problems.map((p) => p.message).join('\n')).toContain('"In UAT"');
  expect(tracker.problems.map((p) => p.message).join('\n')).toContain('first 500');
  expect(tracker.problems.every((p) => p.fix.length > 0)).toBe(true);
  expect(tracker.lines.join('\n')).toMatch(/no slice to read a note from/i);
  expect(report.ok).toBe(false);
});

function stubTracker(): Tracker {
  return {
    listSlices: async () => ({ slices: [], problems: [] }),
    getSlice: async () => null,
    getFeature: async () => null,
    listTasks: async () => ({ tasks: [], problems: [] }),
    listTasksFor: async () => ({ tasks: [], problems: [] }),
    getNote: async () => null,
  };
}

test('with writes on, the tracker section says so and that nothing was written', async () => {
  const given = config({ tracker: { ...jira, writes: { enabled: true } } });
  const text = section(await checkSetup(parts(given)), 'tracker').lines.join('\n');
  expect(text).toMatch(/Writes are switched on/);
  expect(text).toMatch(/did not try to write/);
});

test.each([
  ['Jira answered 401', /credentials/i, /JIRA_EMAIL.*JIRA_TOKEN/],
  ['Jira answered 403', /credentials|permission/i, /JIRA_TOKEN/],
  ['Jira answered 404', /address/i, /tracker\.baseUrl/],
  [
    'Jira answered 400: The value CLAIMS does not exist for the field project.',
    /rejected the query/i,
    /projectKey/,
  ],
  ['Jira could not be reached: the request timed out', /timed out|too long/i, /timeoutMs/],
  ['Jira could not be reached: ENOTFOUND', /address/i, /tracker\.baseUrl/],
])('a tracker failing with "%s" is explained as far as the cause tells', async (cause, what, fix) => {
  const stub: Tracker = {
    ...stubTracker(),
    listSlices: async () => {
      throw down('tracker', cause);
    },
  };
  const report = await checkSetup(
    parts(config(), { tracker: () => ({ tracker: stub, trackerWriter: null }) }),
  );
  const tracker = section(report, 'tracker');
  expect(tracker.status).toBe('problem');
  expect(tracker.problems).toHaveLength(1);
  expect(tracker.problems[0]?.message).toMatch(what);
  // The adapter's own words are passed on, so nothing is guessed beyond them.
  expect(tracker.problems[0]?.message).toContain(cause);
  expect(tracker.problems[0]?.fix).toMatch(fix);
});

test('a cause that says nothing recognisable is passed on without a guess', async () => {
  const stub: Tracker = {
    ...stubTracker(),
    listSlices: async () => {
      throw down('tracker', 'Jira answered in a shape this adapter does not understand');
    },
  };
  const report = await checkSetup(
    parts(config(), { tracker: () => ({ tracker: stub, trackerWriter: null }) }),
  );
  const problem = section(report, 'tracker').problems[0];
  expect(problem?.message).toContain('in a shape this adapter does not understand');
  expect(problem?.message).not.toMatch(/credentials|address|timed out/i);
});

test('slices that list but a note that cannot be read is a problem of its own', async () => {
  const tracker = new InMemoryTracker(sampleData());
  const stub: Tracker = {
    listSlices: (q) => tracker.listSlices(q),
    getSlice: (k) => tracker.getSlice(k),
    getFeature: (k) => tracker.getFeature(k),
    listTasks: (k) => tracker.listTasks(k),
    listTasksFor: (k) => tracker.listTasksFor(k),
    getNote: async () => {
      throw down('tracker', 'Jira answered 403');
    },
  };
  const report = await checkSetup(
    parts(config(), { tracker: () => ({ tracker: stub, trackerWriter: null }) }),
  );
  const section_ = section(report, 'tracker');
  expect(section_.lines.join('\n')).toMatch(/Read \d+ slices/);
  expect(section_.problems[0]?.message).toMatch(/comments/);
  expect(section_.status).toBe('problem');
});

test('a missing secret is a problem in its own section and stops nothing else', async () => {
  const report = await checkSetup(
    parts(config(), {
      tracker: () => {
        throw new ConfigError(
          'The environment variable JIRA_TOKEN (named by tracker.auth.tokenEnv) is not set.',
        );
      },
    }),
  );
  expect(section(report, 'tracker').status).toBe('problem');
  expect(section(report, 'tracker').problems[0]?.message).toContain('JIRA_TOKEN');
  expect(section(report, 'source-control').status).toBe('ok');
});

test('a failing tracker does not stop source control from being checked, nor the other way round', async () => {
  const tracker = new InMemoryTracker(sampleData());
  tracker.failNextCall();
  const one = await checkSetup(parts(config(), { tracker: () => ({ tracker, trackerWriter: null }) }));
  expect(section(one, 'tracker').status).toBe('problem');
  expect(section(one, 'source-control').status).toBe('ok');

  const two = await checkSetup(
    parts(config(), {
      sourceControl: () => {
        throw new Error('anything at all');
      },
    }),
  );
  expect(section(two, 'tracker').status).toBe('ok');
  expect(section(two, 'source-control').status).toBe('problem');
});

test('source control reports each repo, its open pull requests, and the login', async () => {
  const seed = sampleSourceControl();
  const report = await checkSetup(parts(config()));
  const text = section(report, 'source-control').lines.join('\n');
  expect(text).toContain(`The token acts as ${seed.account}`);
  for (const repo of seed.repos) {
    const open = repo.pullRequests.filter((pr) => pr.state === 'open').length;
    expect(text).toMatch(new RegExp(`${repo.repo}: readable, ${open} open pull requests?`));
  }
});

function stubSourceControl(overrides: Partial<SourceControl>): SourceControl {
  const memory = new InMemorySourceControl(sampleSourceControl());
  return Object.assign(Object.create(memory) as SourceControl, {
    checkRepo: (repo: string) => memory.checkRepo(repo),
    whoAmI: () => memory.whoAmI(),
    ...overrides,
  });
}

test('a repo the token cannot see is a problem; the others are still reported', async () => {
  const [first = '', second = ''] = sampleSourceControl().repos.map((r) => r.repo);
  const sourceControl = stubSourceControl({
    checkRepo: async (repo) => (repo === first ? null : { repo, openPullRequests: 100, more: true }),
  });
  const report = await checkSetup(parts(config(), { sourceControl: () => sourceControl }));
  const sc = section(report, 'source-control');
  expect(sc.status).toBe('problem');
  expect(sc.problems).toHaveLength(1);
  expect(sc.problems[0]?.message).toMatch(new RegExp(`${first}: not found`));
  expect(sc.problems[0]?.fix).toMatch(/spell|token/i);
  expect(sc.lines.join('\n')).toContain(`${second}: readable, 100 or more open pull requests`);
});

test.each([
  ['GitHub answered 401', /refused the token/i, /GH_TOKEN/],
  ['GitHub answered 403', /permission/i, /Pull requests/],
  [
    'GitHub is limiting how often this token may ask; retry in 60 seconds',
    /rate limit|limiting/i,
    /later|wait/i,
  ],
  ['GitHub could not be reached: the request timed out', /timed out/i, /timeoutMs/],
  ['GitHub could not be reached: ECONNREFUSED', /address/i, /apiUrl/],
  [
    'GitHub answered with a redirect, which is never followed',
    /renamed|moved/i,
    /new name|sourceControl\.repos/,
  ],
])('a repo failing with "%s" is explained in words', async (cause, what, fix) => {
  const sourceControl = stubSourceControl({
    checkRepo: async () => {
      throw down('source-control', cause);
    },
  });
  const report = await checkSetup(
    parts(config({ sourceControl: github(['insurer/claims-service']) }), {
      sourceControl: () => sourceControl,
    }),
  );
  const problem = section(report, 'source-control').problems[0];
  expect(problem?.message).toMatch(what);
  expect(problem?.message).toContain(cause);
  expect(problem?.fix).toMatch(fix);
});

test('a token that GitHub answers 401 to gets the hint about client secrets', async () => {
  const sourceControl = stubSourceControl({
    whoAmI: async () => {
      throw down('source-control', 'GitHub answered 401');
    },
  });
  const report = await checkSetup(parts(config(), { sourceControl: () => sourceControl }));
  expect(section(report, 'source-control').problems[0]?.fix).toContain(
    'GitHub did not accept this as a token. A GitHub App’s client secret is not a token: use `sourceControl.app`, or a personal access token.',
  );
});

test('source control says a token is in use, and which variable holds it', async () => {
  const text = section(await checkSetup(parts(config())), 'source-control').lines.join('\n');
  expect(text).toContain('It authenticates with a token, read from the environment variable GH_TOKEN.');
});

const appRepos = ['insurer/claims-service', 'Partner/ios-app', 'insurer/android-app'];
const githubApp = (app: Record<string, unknown> = {}, repos: string[] = appRepos) => ({
  kind: 'github',
  app: { appId: '123456', privateKeyEnv: 'GH_APP_KEY', ...app },
  repos,
});
type Installations = (repo: string) => Promise<{ owner: string; installationId: string } | null>;
function stubApp(installationFor: Installations, overrides: Partial<SourceControl> = {}): SourceControl {
  return Object.assign(
    stubSourceControl({
      checkRepo: async (repo) => ({ repo, openPullRequests: 1, more: false }),
      whoAmI: async () => 'rangefinder-lens[bot]',
      ...overrides,
    }),
    { installationFor },
  );
}

test('for a GitHub App it names the app, says a token could be minted, and for which installations', async () => {
  const asked: string[] = [];
  const sourceControl = stubApp(async (repo) => {
    asked.push(repo);
    return repo.startsWith('insurer/')
      ? { owner: 'insurer', installationId: '77' }
      : { owner: 'partner', installationId: '88' };
  });
  const report = await checkSetup(
    parts(config({ sourceControl: githubApp() }), { sourceControl: () => sourceControl }),
  );
  const sc = section(report, 'source-control');
  expect(sc.status).toBe('ok');
  const text = sc.lines.join('\n');
  expect(text).toContain(
    'It authenticates as a GitHub App (app id 123456), with the private key read from the environment variable GH_APP_KEY.',
  );
  expect(text).toContain('A token could be minted for installation 77 (insurer).');
  expect(text).toContain('A token could be minted for installation 88 (partner).');
  expect(text).toContain('The app acts as rangefinder-lens[bot].');
  // One question per owner, not per repository.
  expect(asked).toEqual(['insurer/claims-service', 'Partner/ios-app']);
});

test('repositories refused for the same reason are all named, not only the first', async () => {
  const refused = async () => {
    throw down('source-control', 'GitHub answered 403');
  };
  const sourceControl = stubApp(async () => ({ owner: 'insurer', installationId: '77' }), {
    checkRepo: refused,
  });
  const given = config({
    sourceControl: githubApp({}, ['insurer/claims-service', 'insurer/ios-app', 'insurer/android-app']),
  });
  const sc = section(
    await checkSetup(parts(given, { sourceControl: () => sourceControl })),
    'source-control',
  );
  const said = sc.problems.map((p) => p.message).join(' ');
  expect(said).toContain('insurer/claims-service');
  expect(said).toContain('insurer/ios-app');
  expect(said).toContain('insurer/android-app');
});

test('a key kept in a file is said to be read from the file a variable names', async () => {
  const sourceControl = stubApp(async () => ({ owner: 'insurer', installationId: '77' }));
  const given = config({
    sourceControl: githubApp({ privateKeyEnv: undefined, privateKeyFileEnv: 'GH_APP_KEY_FILE' }),
  });
  const text = section(
    await checkSetup(parts(given, { sourceControl: () => sourceControl })),
    'source-control',
  ).lines.join('\n');
  expect(text).toContain(
    'with the private key read from the file named by the environment variable GH_APP_KEY_FILE',
  );
});

test.each([
  [
    'GitHub refused the app’s key (401): check the app id and private key',
    /refused the app’s key/,
    /sourceControl\.app\.appId.*GH_APP_KEY.*client secret is not/,
  ],
  [
    'the app is not installed where it can see insurer',
    /not installed/,
    /Install the app.*owner of the organisation may need to approve/,
  ],
  [
    'GitHub has no installation 5 of this app: check app.installationId',
    /no installation/,
    /sourceControl\.app\.installationId/,
  ],
  ['GitHub answered 403', /permission/, /app’s permissions.*Pull requests.*accept/],
  ['GitHub answered 401', /refused the app’s token/, /suspended/],
])('for an app, "%s" is explained in words, once', async (cause, what, fix) => {
  const fail = async () => {
    throw down('source-control', cause);
  };
  const sourceControl = stubApp(fail, { checkRepo: fail, whoAmI: fail });
  const report = await checkSetup(
    parts(config({ sourceControl: githubApp() }), { sourceControl: () => sourceControl }),
  );
  const sc = section(report, 'source-control');
  expect(sc.status).toBe('problem');
  expect(sc.problems[0]?.message).toMatch(what);
  expect(sc.problems[0]?.message).toContain(cause);
  expect(sc.problems[0]?.fix).toMatch(fix);
  // The same refusal met by every question is said for the first that met it, not once per repository.
  expect(sc.problems).toHaveLength(1);
  expect(sc.lines.join('\n')).not.toMatch(/could be minted/);
});

test('one owner the app is not installed for does not hide the other', async () => {
  const sourceControl = stubApp(
    async (repo) => {
      if (repo.startsWith('insurer/')) return { owner: 'insurer', installationId: '77' };
      throw down('source-control', 'the app is not installed where it can see partner');
    },
    {
      checkRepo: async (repo) => {
        if (repo.startsWith('insurer/')) return { repo, openPullRequests: 1, more: false };
        throw down('source-control', 'the app is not installed where it can see partner');
      },
    },
  );
  const report = await checkSetup(
    parts(config({ sourceControl: githubApp() }), { sourceControl: () => sourceControl }),
  );
  const sc = section(report, 'source-control');
  expect(sc.lines.join('\n')).toContain('A token could be minted for installation 77 (insurer).');
  expect(sc.lines.join('\n')).toContain('insurer/claims-service: readable');
  expect(sc.problems).toHaveLength(1);
  expect(sc.problems[0]?.message).toContain('partner');
});

test('rangefinder check with an app whose key variable is missing names the variable and the setting', async () => {
  const t = io({});
  const path = realConfig({ sourceControl: githubApp() });
  expect(await run(['check', '--config', path, '--json'], t.value)).toBe(1);
  const body = JSON.parse(t.out.join('\n')) as CheckReport;
  expect(section(body, 'source-control').problems[0]?.message).toBe(
    'The environment variable GH_APP_KEY is not set. (sourceControl.app.privateKeyEnv)',
  );
});

test('rangefinder check with something that is not a key says so without printing it', async () => {
  const clientSecret = '0123456789abcdef0123456789abcdef01234567';
  for (const flags of [[], ['--json']]) {
    const t = io({ GH_APP_KEY: clientSecret });
    expect(
      await run(['check', '--config', realConfig({ sourceControl: githubApp() }), ...flags], t.value),
    ).toBe(1);
    const everything = [...t.out, ...t.err].join('\n');
    expect(everything).toContain('GH_APP_KEY does not hold an RSA private key in PEM form');
    expect(everything).not.toContain(clientSecret);
  }
});

test('at most twenty repos are tried, and the rest are said to have been skipped', async () => {
  const repos = Array.from({ length: 23 }, (_, i) => `insurer/repo-${i}`);
  const asked: string[] = [];
  const sourceControl = stubSourceControl({
    checkRepo: async (repo) => {
      asked.push(repo);
      return { repo, openPullRequests: 0, more: false };
    },
  });
  const report = await checkSetup(
    parts(config({ sourceControl: github(repos) }), { sourceControl: () => sourceControl }),
  );
  expect(asked).toEqual(repos.slice(0, 20));
  expect(section(report, 'source-control').lines.join('\n')).toMatch(/3 more .*not checked/);
  expect(section(report, 'source-control').status).toBe('ok');
});

test('an account GitHub will not name is a problem that says how to put it right', async () => {
  const sourceControl = stubSourceControl({ whoAmI: async () => null });
  const report = await checkSetup(parts(config(), { sourceControl: () => sourceControl }));
  const sc = section(report, 'source-control');
  expect(sc.status).toBe('problem');
  expect(sc.problems[0]?.fix).toContain('sourceControl.login');
});

test('a call that never answers is given up on, and the rest still reported', async () => {
  const stub: Tracker = { ...stubTracker(), listSlices: () => new Promise(() => undefined) };
  const sourceControl = stubSourceControl({ checkRepo: () => new Promise(() => undefined) });
  const report = await checkSetup(
    parts(config(), {
      tracker: () => ({ tracker: stub, trackerWriter: null }),
      sourceControl: () => sourceControl,
      sectionTimeoutMs: 20,
    }),
  );
  expect(section(report, 'tracker').problems[0]?.message).toMatch(/gave up|no answer/i);
  expect(section(report, 'source-control').status).toBe('problem');
  expect(section(report, 'identity').status).toBe('ok');
});

test('the agent is described and never run', async () => {
  let ran = 0;
  const agent = {
    run: async () => {
      ran += 1;
      throw new Error('must not run');
    },
  };
  const given = config({ agent: { kind: 'command', command: ['my-agent', '--secret-flag', '{prompt}'] } });
  const report = await checkSetup(parts(given, { agent: () => agent as never }));
  const section_ = section(report, 'agent');
  expect(section_.status).toBe('ok');
  expect(section_.lines.join('\n')).toMatch(/command/);
  expect(section_.lines.join('\n')).toMatch(/not run/i);
  // Arguments can hold anything, so only the program is named.
  expect(words(report)).not.toContain('--secret-flag');
  expect(ran).toBe(0);
});

test('the notifier is described and never used', async () => {
  let sent = 0;
  const notifier = {
    send: async () => {
      sent += 1;
    },
  };
  const given = config({ notifier: { kind: 'webhook', urlEnv: 'HOOK_URL', format: 'slack' } });
  const report = await checkSetup(parts(given, { notifier: () => notifier as never }));
  const section_ = section(report, 'notifier');
  expect(section_.status).toBe('ok');
  expect(section_.lines.join('\n')).toMatch(/webhook/);
  expect(section_.lines.join('\n')).toContain('HOOK_URL');
  expect(section_.lines.join('\n')).toContain('not tested: checking would post a message');
  expect(sent).toBe(0);
});

test('a notifier whose address is missing is a problem that names the variable', async () => {
  const given = config({ notifier: { kind: 'teams', urlEnv: 'HOOK_URL' } });
  const report = await checkSetup(
    parts(given, {
      notifier: () => {
        throw new ConfigError(
          'The environment variable HOOK_URL (named by urlEnv) is not set. (notifier.urlEnv)',
        );
      },
    }),
  );
  expect(section(report, 'notifier').status).toBe('problem');
  expect(section(report, 'notifier').problems[0]?.message).toContain('HOOK_URL');
});

test('identity is described by kind, without the person’s email', async () => {
  const report = await checkSetup(parts(config()));
  expect(section(report, 'identity').lines.join('\n')).toMatch(/local/);
  expect(words(report)).not.toContain('ada@insurer.example');
});

test('the words end by saying whether anything needs attention', async () => {
  expect(formatCheck(await checkSetup(parts(config()))).at(-1)).toMatch(/Nothing checked needs attention/);
  const tracker = new InMemoryTracker(sampleData());
  tracker.failNextCall();
  const bad = await checkSetup(parts(config(), { tracker: () => ({ tracker, trackerWriter: null }) }));
  expect(formatCheck(bad).at(-1)).toMatch(/1 section needs attention: Tracker/);
  expect(formatCheck(bad).join('\n')).toMatch(/Tracker: problem/);
  expect(formatCheck(bad).join('\n')).toMatch(/To fix: /);
});

// --- through the command line ---

test('rangefinder check on the demo exits 0 with a section per integration', async () => {
  const t = io();
  expect(await run(['check'], t.value)).toBe(0);
  const text = t.out.join('\n');
  for (const title of ['Config', 'Tracker', 'Source control', 'Agent', 'Notifier', 'Identity']) {
    expect(text).toMatch(new RegExp(`^${title}: (ok|not configured)$`, 'm'));
  }
  expect(text).toContain(DEMO);
});

test('rangefinder check --json prints the same as one object', async () => {
  const t = io();
  expect(await run(['check', '--json'], t.value)).toBe(0);
  const body = JSON.parse(t.out.join('\n')) as CheckReport;
  expect(body.ok).toBe(true);
  expect(body.sections.map((s) => s.name)).toContain('source-control');
});

test('check takes no arguments and is in the help', async () => {
  const t = io();
  expect(await run(['check', 'extra'], t.value)).toBe(2);
  const help = io();
  await run(['--help'], help.value);
  expect(help.out.join('\n')).toMatch(/^ {2}check\s+/m);
});

function realConfig(extra: Record<string, unknown> = {}): string {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-check-')), 'c.json');
  writeFileSync(
    path,
    JSON.stringify({
      modules: { plan: false, review: true, boardSummary: true },
      tracker: jira,
      sourceControl: github(['insurer/claims-service']),
      notifier: { kind: 'webhook', urlEnv: 'HOOK_URL' },
      identity: { kind: 'local', user: { id: 'u', name: 'Ada', email: 'ada@insurer.example' } },
      ...extra,
    }),
  );
  return path;
}

test('with no secrets set, each integration says which variable is missing, and the exit code is 1', async () => {
  const t = io({});
  expect(await run(['check', '--config', realConfig(), '--json'], t.value)).toBe(1);
  const body = JSON.parse(t.out.join('\n')) as CheckReport;
  expect(section(body, 'tracker').problems[0]?.message).toMatch(/JIRA_EMAIL|JIRA_TOKEN/);
  expect(section(body, 'source-control').problems[0]?.message).toContain('GH_TOKEN');
  expect(section(body, 'notifier').problems[0]?.message).toContain('HOOK_URL');
  expect(section(body, 'config').status).toBe('ok');
});

test('a config that cannot be loaded is the one problem reported, exit code 1', async () => {
  const t = io({});
  expect(await run(['check', '--config', 'missing-file.json'], t.value)).toBe(1);
  expect(t.out.join('\n')).toMatch(/^Config: problem$/m);
  expect(t.out.join('\n')).toContain('missing-file.json');
  const j = io({});
  expect(await run(['check', '--config', 'missing-file.json', '--json'], j.value)).toBe(1);
  expect((JSON.parse(j.out.join('\n')) as CheckReport).ok).toBe(false);
});

test('no secret is ever printed: not the token, the email or the webhook address', async () => {
  // Nothing listens at these addresses in a test, so every call fails; what matters is what is printed.
  const env = {
    JIRA_EMAIL: SECRET_EMAIL,
    JIRA_TOKEN: SECRET_TOKEN,
    GH_TOKEN: SECRET_TOKEN,
    HOOK_URL: SECRET_HOOK,
  };
  const original = globalThis.fetch;
  // A careless library puts the request in its error; the output must still hold no secret.
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    throw new Error(`failed with ${JSON.stringify(init?.headers)} ${SECRET_EMAIL} ${SECRET_HOOK}`);
  }) as typeof fetch;
  try {
    for (const flags of [[], ['--json']]) {
      const t = io(env);
      expect(await run(['check', '--config', realConfig(), ...flags], t.value)).toBe(1);
      const everything = [...t.out, ...t.err].join('\n');
      expect(everything).not.toContain(SECRET_TOKEN);
      expect(everything).not.toContain(SECRET_EMAIL);
      expect(everything).not.toContain('secretpath');
      expect(everything).not.toContain(Buffer.from(`${SECRET_EMAIL}:${SECRET_TOKEN}`).toString('base64'));
      expect(everything).toContain('could not be reached');
    }
  } finally {
    globalThis.fetch = original;
  }
});
