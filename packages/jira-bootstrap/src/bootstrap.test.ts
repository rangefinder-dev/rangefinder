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
    expect(ran.out.join('\n')).not.toContain('owningTeamField: customfield_99999');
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
  test('matches the stages by name and Jira category, with aliases, and lists what is missing', async () => {
    const jira = fakeJira({ statuses: ['To Do', 'in progress', 'IN REVIEW', 'Ready for Release', 'Done'] });
    const ran = await runAgainst(jira, BASE);
    expect(ran.text).toMatch(/backlog .*To Do/);
    expect(ran.text).toMatch(/in-build .*in progress/);
    expect(ran.text).toMatch(/in-review .*IN REVIEW/);
    expect(ran.text).toMatch(/proved .*Ready for Release/);
    expect(ran.text).toMatch(/released .*Done .*read as released/);
    expect(ran.text).toMatch(/in-testing .*missing/);
    expect(ran.text).toMatch(/Project settings, Board columns/);
    expect(ran.text).toMatch(/could not check how transitions are set/);
    expect(ran.out.join('\n')).toMatch(/"To Do": backlog/);
  });

  test('a To Do status is never planning or specifying, and a disagreeing category is a warning and no mapping', async () => {
    const jira = fakeJira({
      statuses: [
        { name: 'Ready for Dev', category: 'new' },
        { name: 'Specifying', category: 'new' },
        { name: 'Ready for Release', category: 'indeterminate' },
        { name: 'In QA', category: 'indeterminate' },
      ],
    });
    const ran = await runAgainst(jira, BASE);
    const config = ran.out.join('\n');
    expect(ran.text).toMatch(
      /warning: "Ready for Dev" looks like planning, but Jira has it in the To Do category/,
    );
    expect(ran.text).toMatch(/warning: "Specifying" looks like specifying/);
    expect(ran.text).toMatch(/warning: "Ready for Release" looks like proved/);
    expect(config).not.toMatch(/"Ready for Dev":/);
    expect(config).not.toMatch(/"Specifying":/);
    expect(config).not.toMatch(/"Ready for Release":/);
    expect(config).toMatch(/"In QA": in-testing/);
  });

  test('Selected for Development is committed as To Do, and planning only as In Progress', async () => {
    const todo = await runAgainst(
      fakeJira({ statuses: [{ name: 'Selected for Development', category: 'new' }] }),
      BASE,
    );
    expect(todo.out.join('\n')).toMatch(/"Selected for Development": committed/);
    const doing = await runAgainst(
      fakeJira({ statuses: [{ name: 'Selected for Development', category: 'indeterminate' }] }),
      BASE,
    );
    expect(doing.out.join('\n')).toMatch(/"Selected for Development": planning/);
  });

  test('Done is read as proved where nothing else says proved, and says so', async () => {
    const ran = await runAgainst(fakeJira({ statuses: ['To Do', 'In Progress', 'Done'] }), BASE);
    expect(ran.out.join('\n')).toMatch(/"Done": proved/);
    expect(ran.text).toMatch(/Done.*read as proved.*no other status says proved/);
  });

  test('a status is mapped to one stage only', async () => {
    const jira = fakeJira({ statuses: ['Done'] });
    const ran = await runAgainst(jira, BASE);
    const mapped = ran.out.join('\n').match(/^\s+"Done": /gm) ?? [];
    expect(mapped).toHaveLength(1);
  });

  test('a status that gives no category is mapped by name and says it was not checked', async () => {
    const jira = fakeJira({
      override: {
        'GET /rest/api/3/project/RF/statuses': [{ name: 'Story', statuses: [{ name: 'In Progress' }] }],
      },
    });
    const ran = await runAgainst(jira, BASE);
    expect(ran.text).toMatch(/in-build .*In Progress .*gave no category/);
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

  test('a run that stopped half way is finished by the next: "partly there", the missing ones only', async () => {
    const jira = fakeJira({ failNth: { match: 'POST /rest/api/3/issue', n: 3, status: 500 } });
    const args = [...BASE, '--sample-issues', '--apply'];
    const first = await runAgainst(jira, args);
    // Epic and the first story are made; the second story fails, and nothing after it is tried.
    expect(jira.state.issues).toHaveLength(2);
    expect(first.text).toMatch(/not confirmed created/);
    expect(first.text).toMatch(/No more sample issues were made/);
    const second = await runAgainst(jira, args);
    expect(second.text).toMatch(/partly there: 2 of 5/);
    expect(jira.state.issues).toHaveLength(5);
    expect(jira.state.issues.map((i) => i.fields.summary)).toHaveLength(5);
    const parent = (n: number) => (jira.state.issues[n]?.fields.parent as { key: string } | undefined)?.key;
    expect(parent(2)).toBe('RF-1');
    expect(parent(3)).toBe('RF-2');
    const third = await runAgainst(jira, args);
    expect(third.text).toMatch(/already there: all 5/);
    expect(jira.state.issues).toHaveLength(5);
  });

  test('says that Jira search can lag, after making any', async () => {
    const ran = await runAgainst(fakeJira(), [...BASE, '--sample-issues', '--apply']);
    expect(ran.text).toMatch(/search can lag/);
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
    expect(out).toContain('projectKey: "RF"');
    expect(out).toMatch(/# .*Owning team/);
  });

  test('goes to --config-out when given with --apply, and is then not printed', async () => {
    const jira = fakeJira();
    const ran = await runAgainst(jira, [...BASE, '--apply', '--config-out', 'rf.yaml']);
    expect(Object.keys(ran.files)).toEqual(['rf.yaml']);
    expect(ran.files['rf.yaml']).toContain('tracker:');
    expect(ran.out.join('\n')).not.toContain('tracker:\n');
    expect(ran.files['rf.yaml']).not.toContain(SENTINEL_TOKEN);
  });

  test('a dry run does not write --config-out, and prints the fragment instead', async () => {
    const jira = fakeJira();
    const ran = await runAgainst(jira, [...BASE, '--config-out', 'rf.yaml']);
    expect(ran.files).toEqual({});
    expect(ran.out.join('\n')).toContain('tracker:');
    expect(ran.text).toMatch(/dry run does not write rf\.yaml/i);
  });

  test('a second apply does not replace the file without --force-config, and says how', async () => {
    const jira = fakeJira();
    const files: Record<string, string> = { 'there.yaml': 'old' };
    const ran = await runAgainst(jira, [...BASE, '--apply', '--config-out', 'there.yaml'], undefined, files);
    expect(ran.code).toBe(1);
    expect(files['there.yaml']).toBe('old');
    expect(ran.text).toMatch(/there\.yaml already exists and was not changed.*--force-config/);
    expect(ran.out.join('\n')).toContain('tracker:');
  });

  test('--force-config replaces it, so apply, add by hand, run again works', async () => {
    const jira = fakeJira();
    const files: Record<string, string> = {};
    const args = [...BASE, ...TEAMS, '--apply', '--config-out', 'rf.yaml'];
    expect((await runAgainst(jira, args, undefined, files)).code).toBe(0);
    expect(files['rf.yaml']).not.toContain('owningTeamField');
    const id = jira.addProjectField('Owning team', 'option');
    expect((await runAgainst(jira, args, undefined, files)).code).toBe(1);
    const again = await runAgainst(jira, [...args, '--force-config'], undefined, files);
    expect(again.code).toBe(0);
    expect(files['rf.yaml']).toContain(`owningTeamField: ${id}`);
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
    ['Jira puts the token in the account name', () => fakeJira({ echoSentinelIn: 'displayName' }), []],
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
  test.each(scenarios)(
    'the token and email appear nowhere, and nothing had to be removed: %s',
    async (_name, make, extra) => {
      const jira = make();
      const ran = await runAgainst(jira, [...BASE, ...extra, '--apply', '--config-out', 'rf.yaml']);
      const everything = [ran.text, ...Object.values(ran.files)].join('\n');
      expect(everything).not.toContain(SENTINEL_TOKEN);
      expect(everything).not.toContain(Buffer.from(`${EMAIL}:${SENTINEL_TOKEN}`).toString('base64'));
      expect(everything).not.toContain(EMAIL);
      // The last guard replaces a secret with this. If it is there, the script printed one and the guard hid it.
      expect(everything).not.toContain('[removed]');
    },
  );

  test('where Jira puts the token in a project name that is printed, the guard hides it', async () => {
    const jira = fakeJira({ echoSentinelIn: 'projectName' });
    const ran = await runAgainst(jira, BASE);
    expect(ran.text).not.toContain(SENTINEL_TOKEN);
    expect(ran.text).toContain('[removed]');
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

describe('what a failed write says', () => {
  test('a 5xx is "not confirmed created", never "nothing was created"', async () => {
    const jira = fakeJira({ refuse: { 'POST /rest/api/3/issueLinkType': 503 } });
    const ran = await runAgainst(jira, [...BASE, '--apply']);
    expect(ran.text).toMatch(/tried: HTTP 503; not confirmed created, check Jira by hand/);
    expect(ran.text).not.toMatch(/HTTP 503 \(nothing was created\)/);
  });

  test('no answer at all is "not confirmed created" too', async () => {
    const jira = fakeJira({ networkFailureOn: 'POST /rest/api/3/issueLinkType' });
    const ran = await runAgainst(jira, [...BASE, '--apply']);
    expect(ran.text).toMatch(/tried: no answer came .*not confirmed created, check Jira by hand/);
  });

  test('a refusal that is certain says nothing was created', async () => {
    const jira = fakeJira({ refuse: { 'POST /rest/api/3/issueLinkType': 403 } });
    const ran = await runAgainst(jira, [...BASE, '--apply']);
    expect(ran.text).toMatch(/tried: HTTP 403 \(nothing was created\)/);
  });
});

describe('fields on a second run', () => {
  const classic = () => fakeJira({ style: 'classic', issueTypes: ['Epic', 'Story', 'Sub-task', 'Bug'] });

  test('the reminder about the screens is kept, in the report and in the config', async () => {
    const jira = classic();
    const args = [...BASE, ...TEAMS, '--apply'];
    await runAgainst(jira, args);
    const second = await runAgainst(jira, args);
    expect(second.text).toMatch(/already there: field "Owning team"/);
    expect(second.text).toMatch(/do this by hand: check that "Owning team" is on the screens/);
    expect(second.out.join('\n')).toMatch(/# .*Owning team: check the field is on the project's screens/);
  });

  test('a field that belongs to another project is said to be, and not taken', async () => {
    const jira = fakeJira({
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
    expect(ran.text).toMatch(/customfield_99999\) belongs to another project and is not used here/);
    expect(ran.text).not.toMatch(/already there: field "Owning team"/);
  });

  test('a site-wide field is not taken for a team-managed project, and that is said', async () => {
    const jira = fakeJira({
      style: 'next-gen',
      fields: [{ id: 'customfield_55555', name: 'Owning team', custom: true, schema: { type: 'option' } }],
    });
    const ran = await runAgainst(jira, [...BASE, ...TEAMS]);
    expect(ran.text).toMatch(/site-wide field called "Owning team" \(customfield_55555\) exists/);
    expect(ran.out.join('\n')).not.toContain('owningTeamField: customfield_55555');
  });

  test('teams missing from the options are added on a re-run, and read back', async () => {
    const jira = classic();
    await runAgainst(jira, [...BASE, '--team', 'Platform', '--apply']);
    const id = jira.state.fields.find((f) => f.name === 'Owning team')?.id as string;
    expect(jira.state.options[id]).toEqual(['Platform']);
    const dry = await runAgainst(jira, [...BASE, '--team', 'Platform', '--team', 'Claims']);
    expect(dry.text).toMatch(/would create: options Claims on the field/);
    expect(jira.state.options[id]).toEqual(['Platform']);
    const ran = await runAgainst(jira, [...BASE, '--team', 'Platform', '--team', 'Claims', '--apply']);
    expect(ran.text).toMatch(/created: options Claims on the field/);
    expect(ran.text).toMatch(/read back: options: Platform, Claims/);
    expect(jira.state.options[id]).toEqual(['Platform', 'Claims']);
    const again = await runAgainst(jira, [...BASE, '--team', 'Platform', '--team', 'Claims', '--apply']);
    expect(again.text).toMatch(/already there: options of "Owning team"/);
    expect(jira.state.options[id]).toEqual(['Platform', 'Claims']);
  });
});

describe('text from Jira', () => {
  test('control characters in names never reach a line of the report', async () => {
    const jira = fakeJira({
      projectName: 'Name\u0085with\u2028breaks\u001b[31m',
      statuses: ['To\u2028Do', 'In\u0085Progress'],
    });
    const ran = await runAgainst(jira, BASE);
    for (const line of ran.out) expect(line).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/);
  });
});

describe('the mapping', () => {
  const PLAIN = ['--site', 'https://example.atlassian.net', '--project', 'RF'];
  const book = (types: string[]) => fakeJira({ style: 'classic', issueTypes: types });

  test('a new setup follows the book: Epic is the slice, Task the task, Initiative the feature where there is one', async () => {
    const jira = book(['Initiative', 'Epic', 'Task', 'Story', 'Sub-task', 'Bug']);
    const ran = await runAgainst(jira, [...PLAIN, '--apply', '--config-out', 'rf.yaml']);
    expect(ran.code).toBe(0);
    const config = ran.files['rf.yaml'] as string;
    expect(config).toContain('mapping: slice-epic');
    expect(config).toContain('feature: "Initiative"');
    expect(config).toContain('slice: "Epic"');
    expect(config).toContain('task: "Task"');
    expect(config).not.toContain('"Sub-task"');
  });

  test('where the plan has no level above epic, no feature is read, and nothing is asked to be added', async () => {
    const jira = book(['Epic', 'Task', 'Story', 'Bug']);
    const ran = await runAgainst(jira, [...PLAIN, '--apply', '--config-out', 'rf.yaml']);
    expect(ran.code).toBe(0);
    expect(ran.files['rf.yaml']).toContain('feature: null');
    expect(ran.text).toMatch(/no issue type Initiative.*written as feature: null/);
    expect(ran.text).not.toMatch(/issue type Initiative is missing/);
  });

  test('a missing Epic or Task is for the owner to add by hand, as a missing Story was', async () => {
    const jira = book(['Initiative', 'Story', 'Bug']);
    const ran = await runAgainst(jira, [...PLAIN]);
    expect(ran.text).toMatch(/issue type Epic is missing/);
    expect(ran.text).toMatch(/issue type Task is missing/);
  });

  test('the classic mapping is still there for those who ask, and is written to the config too', async () => {
    const jira = fakeJira({ style: 'classic', issueTypes: ['Epic', 'Story', 'Sub-task', 'Bug'] });
    const ran = await runAgainst(jira, [
      ...PLAIN,
      '--mapping',
      'feature-epic',
      '--apply',
      '--config-out',
      'rf.yaml',
    ]);
    const config = ran.files['rf.yaml'] as string;
    expect(config).toContain('mapping: feature-epic');
    expect(config).toContain('slice: "Story"');
    expect(config).toContain('task: "Sub-task"');
  });

  test('the sample issues follow the mapping: tasks hang from an epic, and a feature sits above', async () => {
    const jira = book(['Initiative', 'Epic', 'Task', 'Bug']);
    await runAgainst(jira, [...PLAIN, '--sample-issues', '--apply']);
    const kinds = jira.state.issues.map((i) => (i.fields.issuetype as { name: string }).name);
    expect(kinds).toEqual(['Initiative', 'Epic', 'Epic', 'Task', 'Bug']);
    const parents = jira.state.issues.map((i) => (i.fields.parent as { key: string } | undefined)?.key);
    expect(parents).toEqual([undefined, 'RF-1', 'RF-1', 'RF-2', undefined]);
  });

  test('without a type above a slice the sample epics stand alone', async () => {
    const jira = book(['Epic', 'Task', 'Bug']);
    await runAgainst(jira, [...PLAIN, '--sample-issues', '--apply']);
    const kinds = jira.state.issues.map((i) => (i.fields.issuetype as { name: string }).name);
    expect(kinds).toEqual(['Epic', 'Epic', 'Task', 'Bug']);
    const parents = jira.state.issues.map((i) => (i.fields.parent as { key: string } | undefined)?.key);
    expect(parents).toEqual([undefined, undefined, 'RF-1', undefined]);
  });

  test('the config of a new setup loads, and says the mapping it reads by', async () => {
    const { loadConfigText } = await import('@rangefinder-dev/compose');
    const jira = book(['Initiative', 'Epic', 'Task', 'Bug']);
    const ran = await runAgainst(jira, [...PLAIN, '--apply', '--config-out', 'rf.yaml']);
    const wrapped = [
      'modules:',
      '  plan: false',
      '  review: false',
      '  boardSummary: false',
      'identity:',
      '  kind: local',
      '  user:',
      '    id: u',
      '    name: U',
      '    email: u@example.com',
      'defaultTeam: null',
      ran.files['rf.yaml'] as string,
    ].join('\n');
    const config = loadConfigText(wrapped, 'the fragment');
    if (config.tracker.kind !== 'jira') throw new Error('not jira');
    expect(config.tracker.mapping).toBe('slice-epic');
    expect(config.tracker.issueTypes).toEqual({ feature: 'Initiative', slice: 'Epic', task: 'Task' });
  });
});
