import { describe, expect, test } from 'vitest';
import { EMAIL, fakeJira, SENTINEL_TOKEN, SITE } from './test-support/fake-jira.js';
import { BASE, runAgainst } from './test-support/harness.js';

const ALLOWED: Array<[string, RegExp]> = [
  ['GET', /^\/rest\/api\/3\/myself$/],
  ['GET', /^\/rest\/api\/3\/project\/RF(\?.*)?$/],
  ['GET', /^\/rest\/api\/3\/project\/RF\/statuses$/],
  ['GET', /^\/rest\/api\/3\/project\/RF\/version(\?.*)?$/],
  ['GET', /^\/rest\/api\/3\/issuetype$/],
  ['GET', /^\/rest\/api\/3\/issuetype\/project\?projectId=\d+$/],
  ['POST', /^\/rest\/api\/3\/issuetype$/],
  ['GET', /^\/rest\/api\/3\/field$/],
  ['POST', /^\/rest\/api\/3\/field$/],
  ['GET', /^\/rest\/api\/3\/field\/[A-Za-z0-9_]+\/context(\?.*)?$/],
  ['GET', /^\/rest\/api\/3\/field\/[A-Za-z0-9_]+\/context\/\d+\/option(\?.*)?$/],
  ['POST', /^\/rest\/api\/3\/field\/[A-Za-z0-9_]+\/context\/\d+\/option$/],
  ['GET', /^\/rest\/api\/3\/issueLinkType$/],
  ['POST', /^\/rest\/api\/3\/issueLinkType$/],
  ['POST', /^\/rest\/api\/3\/version$/],
  ['POST', /^\/rest\/api\/3\/search\/jql$/],
  ['POST', /^\/rest\/api\/3\/issue$/],
  ['GET', /^\/rest\/api\/3\/issue\/RF-\d+(\?.*)?$/],
];

const TEAMS = ['--team', 'Platform', '--team', 'Claims'];

describe('a dry run', () => {
  test('reads, makes no write, and says what it would create and what it cannot', async () => {
    const jira = fakeJira();
    const ran = await runAgainst(jira, [...BASE, ...TEAMS, '--version', 'v1', '--sample-issues']);
    expect(ran.code).toBe(0);
    expect(jira.writes()).toEqual([]);
    expect(ran.text).toMatch(/DRY RUN/);
    expect(ran.text).toMatch(/would create: .*Blocks/);
    expect(ran.text).toMatch(/would create: .*Release contains/);
    expect(ran.text).toMatch(/would create: .*v1/);
    expect(ran.text).toMatch(/would create: .*Sample: /);
    expect(ran.text).toMatch(/not possible by the API, do this by hand: .*Owning team/);
    expect(jira.state.issues).toEqual([]);
  });
});

describe('--apply', () => {
  test('creates once, reads each write back, and a second run creates nothing', async () => {
    const jira = fakeJira({ style: 'classic', issueTypes: ['Epic', 'Story', 'Sub-task', 'Bug'] });
    const args = [...BASE, ...TEAMS, '--version', 'v1', '--version', 'v2', '--sample-issues', '--apply'];
    const first = await runAgainst(jira, args);
    expect(first.code).toBe(0);
    expect(first.text).toMatch(/created: .*Blocks/);
    expect(first.text).toMatch(/read back/i);
    expect(jira.state.linkTypes.map((l) => l.name)).toEqual(
      expect.arrayContaining(['Blocks', 'Release contains']),
    );
    expect(jira.state.versions.map((v) => v.name)).toEqual(['v1', 'v2']);
    expect(jira.state.versions.every((v) => v.released === false)).toBe(true);
    expect(jira.state.issues).toHaveLength(5);

    const writesAfterFirst = jira.writes().length;
    const second = await runAgainst(jira, args);
    expect(jira.writes()).toHaveLength(writesAfterFirst);
    expect(second.text).toMatch(/already there: .*Blocks/);
    expect(second.text).toMatch(/already there: .*v1/);
    expect(second.text).not.toMatch(/\bcreated:/);
    expect(jira.state.issues).toHaveLength(5);
  });

  test('a link type and a version that exist are never changed or duplicated', async () => {
    const jira = fakeJira({
      linkTypes: [{ name: 'blocks', inward: 'is blocked by', outward: 'blocks' }],
      versions: ['v1'],
    });
    await runAgainst(jira, [...BASE, '--version', 'v1', '--apply']);
    expect(jira.state.linkTypes.filter((l) => l.name.toLowerCase() === 'blocks')).toHaveLength(1);
    expect(jira.state.versions.filter((v) => v.name === 'v1')).toHaveLength(1);
  });
});

describe('team-managed and company-managed projects', () => {
  test('says what a team-managed project cannot take from the API', async () => {
    const jira = fakeJira({ style: 'next-gen' });
    const ran = await runAgainst(jira, [...BASE, ...TEAMS, '--apply']);
    expect(ran.text).toMatch(/team-managed/);
    expect(ran.text).toMatch(/Project settings/);
    expect(jira.writes().some((w) => w.path === '/rest/api/3/field')).toBe(false);
    expect(jira.writes().some((w) => w.path === '/rest/api/3/issuetype')).toBe(false);
    expect(ran.text).toMatch(/not possible by the API, do this by hand: .*Release/);
  });

  test('a company-managed project: the fields are created, and the screens are left to a person', async () => {
    const jira = fakeJira({ style: 'classic', issueTypes: ['Epic', 'Story', 'Sub-task', 'Bug'] });
    const ran = await runAgainst(jira, [...BASE, ...TEAMS, '--apply']);
    expect(ran.text).toMatch(/company-managed/);
    const owning = jira.state.fields.find((f) => f.name === 'Owning team');
    expect(owning).toBeDefined();
    expect(jira.state.options[owning?.id ?? '']).toEqual(['Platform', 'Claims']);
    expect(jira.state.fields.some((f) => f.name === 'Needed by')).toBe(true);
    expect(ran.text).toMatch(/screens/);
    expect(ran.out.join('\n')).toContain(owning?.id);
  });

  test('a company-managed project: the Release type is created globally and the scheme is left to a person', async () => {
    const jira = fakeJira({ style: 'classic', issueTypes: ['Epic', 'Story', 'Sub-task', 'Bug'] });
    const ran = await runAgainst(jira, [...BASE, '--apply']);
    expect(jira.state.issueTypes.some((t) => t.name === 'Release')).toBe(true);
    expect(ran.text).toMatch(/issue type scheme/);
  });

  test('a field the owner added by hand to a team-managed project is found by name on the next run', async () => {
    const jira = fakeJira({ style: 'next-gen' });
    const id = jira.addProjectField('Owning team', 'option');
    const ran = await runAgainst(jira, [...BASE, ...TEAMS]);
    expect(ran.text).toMatch(new RegExp(`already there: .*Owning team.*${id}`));
    const config = ran.out.join('\n');
    expect(config).toContain(`owningTeamField: ${id}`);
  });

  test('a field of the same name that belongs to another project is not taken', async () => {
    const jira = fakeJira({
      style: 'next-gen',
      fields: [
        {
          id: 'customfield_99999',
          name: 'Owning team',
          custom: true,
          schema: { type: 'option' },
          scope: { type: 'PROJECT', project: { id: '77777' } },
        },
      ],
    });
    const ran = await runAgainst(jira, [...BASE, ...TEAMS]);
    expect(ran.text).not.toContain('customfield_99999');
  });
});

describe('a refusal does not stop the run', () => {
  test('a 403 on field creation gives a manual step and the run goes on', async () => {
    const jira = fakeJira({
      style: 'classic',
      issueTypes: ['Epic', 'Story', 'Sub-task', 'Bug'],
      refuse: { 'POST /rest/api/3/field': 403 },
    });
    const ran = await runAgainst(jira, [...BASE, ...TEAMS, '--apply']);
    expect(ran.code).toBe(0);
    expect(ran.text).toMatch(/tried: HTTP 403/);
    expect(ran.text).toMatch(/do this by hand: .*Owning team/);
    expect(jira.state.linkTypes.some((l) => l.name === 'Release contains')).toBe(true);
    // Jira's own words are never repeated.
    expect(ran.text).not.toContain('refused');
  });

  test('a response in a shape it does not know stops that step, not the run', async () => {
    const jira = fakeJira({ override: { 'GET /rest/api/3/issueLinkType': { surprise: true } } });
    const ran = await runAgainst(jira, [...BASE, '--apply']);
    expect(ran.code).toBe(0);
    expect(ran.text).toMatch(/not understood/);
    expect(jira.state.linkTypes.map((l) => l.name)).not.toContain('Blocks');
    expect(ran.text).toMatch(/Statuses/);
  });

  test('a wrong account or project stops the run at once, with a reason and no secret', async () => {
    const jira = fakeJira({ refuse: { 'GET /rest/api/3/project/RF': 404 } });
    const ran = await runAgainst(jira, [...BASE, '--apply']);
    expect(ran.code).toBe(1);
    expect(ran.text).toMatch(/HTTP 404/);
    expect(jira.writes()).toEqual([]);
  });

  test('the wrong credentials stop the run before anything is asked', async () => {
    const jira = fakeJira();
    const ran = await runAgainst(jira, BASE, {
      JIRA_BOOTSTRAP_EMAIL: EMAIL,
      JIRA_BOOTSTRAP_TOKEN: 'wrong-token',
    });
    expect(ran.code).toBe(1);
    expect(ran.text).toMatch(/HTTP 401/);
    expect(ran.text).not.toContain('wrong-token');
    expect(jira.requests).toHaveLength(1);
  });

  test('a missing variable is named by its name, and nothing is sent', async () => {
    const jira = fakeJira();
    const ran = await runAgainst(jira, BASE, { JIRA_BOOTSTRAP_EMAIL: EMAIL });
    expect(ran.code).toBe(1);
    expect(ran.text).toContain('JIRA_BOOTSTRAP_TOKEN');
    expect(jira.requests).toEqual([]);
  });
});

describe('rate limits', () => {
  test('waits for Retry-After once and goes on', async () => {
    const jira = fakeJira({
      rateLimit: { match: 'GET /rest/api/3/issueLinkType', times: 1, retryAfter: '3' },
    });
    const ran = await runAgainst(jira, BASE);
    expect(ran.sleeps).toEqual([3000]);
    expect(ran.text).toMatch(/Blocks/);
  });

  test('a second 429 is reported and not waited for again', async () => {
    const jira = fakeJira({
      rateLimit: { match: 'GET /rest/api/3/issueLinkType', times: 5, retryAfter: '1' },
    });
    const ran = await runAgainst(jira, BASE);
    expect(ran.sleeps).toEqual([1000]);
    expect(ran.text).toMatch(/HTTP 429/);
    expect(ran.code).toBe(0);
  });
});

describe('statuses', () => {
  test('matches the stages by name, ignoring case, with aliases, and lists what is missing', async () => {
    const jira = fakeJira({ statuses: ['To Do', 'in progress', 'IN REVIEW', 'Ready for Release', 'Done'] });
    const ran = await runAgainst(jira, BASE);
    expect(ran.text).toMatch(/planning .*To Do/);
    expect(ran.text).toMatch(/in-build .*in progress/);
    expect(ran.text).toMatch(/proved .*Ready for Release/);
    expect(ran.text).toMatch(/in-testing .*missing/);
    expect(ran.text).toMatch(/Project settings, Board columns/);
    expect(ran.text).toMatch(/could not check how transitions are set/);
    expect(ran.out.join('\n')).toMatch(/"To Do": planning/);
  });

  test('a status is mapped to one stage only', async () => {
    const jira = fakeJira({ statuses: ['Done'] });
    const ran = await runAgainst(jira, BASE);
    const mapped = ran.out.join('\n').match(/^\s+"Done": /gm) ?? [];
    expect(mapped).toHaveLength(1);
  });
});

describe('sample issues', () => {
  test('are made once, labelled, and never again', async () => {
    const jira = fakeJira();
    const args = [...BASE, '--sample-issues', '--apply'];
    await runAgainst(jira, args);
    expect(jira.state.issues).toHaveLength(5);
    for (const issue of jira.state.issues) {
      expect(issue.fields.labels).toEqual(['rangefinder-sample']);
      expect(String(issue.fields.summary)).toMatch(/^Sample: /);
    }
    const kinds = jira.state.issues.map((i) => (i.fields.issuetype as { name: string }).name);
    expect(kinds).toEqual(['Epic', 'Story', 'Story', 'Subtask', 'Bug']);
    const parents = jira.state.issues.map((i) => (i.fields.parent as { key: string } | undefined)?.key);
    expect(parents).toEqual([undefined, 'RF-1', 'RF-1', 'RF-2', undefined]);
    await runAgainst(jira, args);
    expect(jira.state.issues).toHaveLength(5);
  });

  test('are not made unless asked for', async () => {
    const jira = fakeJira();
    await runAgainst(jira, [...BASE, '--apply']);
    expect(jira.state.issues).toEqual([]);
  });

  test('where the search for them is refused, none is made', async () => {
    const jira = fakeJira({ refuse: { 'POST /rest/api/3/search/jql': 400 } });
    const ran = await runAgainst(jira, [...BASE, '--sample-issues', '--apply']);
    expect(jira.state.issues).toEqual([]);
    expect(ran.text).toMatch(/tried: HTTP 400/);
  });
});

describe('the config fragment', () => {
  test('names the usual Rangefinder variables, has no secret, and says what is manual', async () => {
    const jira = fakeJira();
    const ran = await runAgainst(jira, [...BASE, ...TEAMS]);
    const out = ran.out.join('\n');
    expect(out).toContain('tracker:');
    expect(out).toContain('emailEnv: RANGEFINDER_JIRA_EMAIL');
    expect(out).toContain('tokenEnv: RANGEFINDER_JIRA_TOKEN');
    expect(out).toContain(`baseUrl: "${SITE}"`);
    expect(out).toContain('projectKey: RF');
    expect(out).toMatch(/# .*Owning team/);
  });

  test('goes to --config-out when given, and is then not printed', async () => {
    const jira = fakeJira();
    const ran = await runAgainst(jira, [...BASE, '--config-out', 'rf.yaml']);
    expect(Object.keys(ran.files)).toEqual(['rf.yaml']);
    expect(ran.files['rf.yaml']).toContain('tracker:');
    expect(ran.out.join('\n')).not.toContain('tracker:\n');
    expect(ran.files['rf.yaml']).not.toContain(SENTINEL_TOKEN);
  });

  test('an existing file is never overwritten', async () => {
    const jira = fakeJira();
    const out: string[] = [];
    const { run } = await import('./run.js');
    const code = await run([...BASE, '--config-out', 'there.yaml'], {
      fetch: jira.fetch,
      env: { JIRA_BOOTSTRAP_EMAIL: EMAIL, JIRA_BOOTSTRAP_TOKEN: SENTINEL_TOKEN },
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      writeNewFile: () => {
        throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
      },
    });
    expect(code).toBe(1);
    expect(out.join('\n')).toMatch(/there\.yaml.*already exists/);
  });
});

describe('secrets', () => {
  const scenarios: Array<[string, () => ReturnType<typeof fakeJira>, string[]]> = [
    ['a dry run', () => fakeJira(), []],
    [
      'an apply with everything',
      () => fakeJira({ style: 'classic' }),
      ['--apply', '--sample-issues', ...TEAMS],
    ],
    [
      'every write refused',
      () =>
        fakeJira({
          style: 'classic',
          refuse: {
            'POST /rest/api/3/field': 403,
            'POST /rest/api/3/issueLinkType': 403,
            'POST /rest/api/3/version': 403,
            'POST /rest/api/3/issue': 400,
            'POST /rest/api/3/issuetype': 403,
          },
        }),
      ['--apply', '--sample-issues', '--version', 'v1', ...TEAMS],
    ],
    [
      'a network failure that carries the token',
      () => fakeJira({ networkFailure: '/rest/api/3/myself' }),
      [],
    ],
    [
      'a network failure later on',
      () => fakeJira({ networkFailure: '/rest/api/3/issueLinkType' }),
      ['--apply'],
    ],
  ];
  test.each(scenarios)('the token and email appear nowhere: %s', async (_name, make, extra) => {
    const jira = make();
    const ran = await runAgainst(jira, [...BASE, ...extra, '--config-out', 'rf.yaml']);
    const everything = [ran.text, ...Object.values(ran.files)].join('\n');
    expect(everything).not.toContain(SENTINEL_TOKEN);
    expect(everything).not.toContain(Buffer.from(`${EMAIL}:${SENTINEL_TOKEN}`).toString('base64'));
    expect(everything).not.toContain(EMAIL);
  });

  test('the credentials go only in the Authorization header, to the --site host', async () => {
    const jira = fakeJira();
    await runAgainst(jira, BASE);
    expect(jira.requests.length).toBeGreaterThan(3);
    for (const r of jira.requests) {
      expect(r.origin).toBe(SITE);
      expect(r.authorization).toMatch(/^Basic /);
      expect(r.redirect).toBe('manual');
      expect(JSON.stringify(r.body ?? null)).not.toContain(SENTINEL_TOKEN);
    }
  });
});

describe('safety', () => {
  test('only the allowed methods and paths are ever called, and never PUT or DELETE', async () => {
    const jira = fakeJira({ style: 'classic', issueTypes: ['Epic', 'Story', 'Sub-task', 'Bug'] });
    await runAgainst(jira, [...BASE, ...TEAMS, '--version', 'v1', '--sample-issues', '--apply']);
    await runAgainst(jira, [...BASE, ...TEAMS, '--version', 'v1', '--sample-issues', '--apply']);
    expect(jira.requests.length).toBeGreaterThan(10);
    for (const r of jira.requests) {
      expect(['GET', 'POST']).toContain(r.method);
      const allowed = ALLOWED.some(([method, path]) => method === r.method && path.test(r.path));
      expect(allowed, `${r.method} ${r.path}`).toBe(true);
    }
  });

  test('the recorded set of writes, in full, for one apply', async () => {
    const jira = fakeJira({ style: 'classic', issueTypes: ['Epic', 'Story', 'Sub-task', 'Bug'] });
    await runAgainst(jira, [...BASE, ...TEAMS, '--version', 'v1', '--sample-issues', '--apply']);
    const set = new Set(
      jira
        .writes()
        .map(
          (w) =>
            `${w.method} ${w.path.replace(/customfield_\d+/g, 'customfield_N').replace(/\/context\/\d+\//, '/context/N/')}`,
        ),
    );
    expect([...set].sort()).toEqual([
      'POST /rest/api/3/field',
      'POST /rest/api/3/field/customfield_N/context/N/option',
      'POST /rest/api/3/issue',
      'POST /rest/api/3/issueLinkType',
      'POST /rest/api/3/issuetype',
      'POST /rest/api/3/version',
    ]);
  });

  test('a page cap: more than 20 pages of versions are not read', async () => {
    const names = Array.from({ length: 60 }, (_, i) => `v${i}`);
    const jira = fakeJira({ versions: names, versionPageSize: 2 });
    const ran = await runAgainst(jira, [...BASE, '--version', 'v59']);
    const pages = jira.requests.filter((r) => r.path.startsWith('/rest/api/3/project/RF/version'));
    expect(pages.length).toBeLessThanOrEqual(20);
    expect(ran.text).toMatch(/not read past 20 pages/);
  });
});
