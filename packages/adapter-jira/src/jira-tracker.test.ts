import { sampleData } from '@rangefinder-dev/adapter-memory';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { trackerContract } from '@rangefinder-dev/testing';
import { describe, expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
import { JiraTracker } from './jira-tracker.js';
import {
  fakeJira,
  type JiraIssue,
  STAGE_TO_STATUS,
  singleProjectSeed,
  TEAM_FIELD,
} from './test-support/fake-jira.js';

const statusMap = Object.fromEntries(
  Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage]),
);

const config = (overrides: Record<string, unknown> = {}) =>
  JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap,
    owningTeamField: TEAM_FIELD,
    ...overrides,
  });

const credentials = { email: 'bot@example.com', token: 'tok-secret' };

/** The sample data as one Jira project holds it: QUOTE-1 is CLAIM-301, the feature "Make a claim" is CLAIM-102. */
const seed = () => singleProjectSeed(sampleData());

function make(options: Parameters<typeof fakeJira>[1] = {}, overrides: Record<string, unknown> = {}) {
  const jira = fakeJira(seed(), options);
  const tracker = new JiraTracker(config(overrides), credentials, { fetch: jira.fetch });
  return { jira, tracker };
}

const story = (key: string, status: string, extra: Record<string, unknown> = {}): JiraIssue => ({
  key,
  fields: {
    summary: `Story ${key}`,
    issuetype: { name: 'Story' },
    status: { name: status },
    updated: '2026-11-20T10:00:00.000+1100',
    labels: [],
    ...extra,
  },
});
const subtask = (key: string, parent: string, status: string): JiraIssue => ({
  key,
  fields: {
    summary: `Task ${key}`,
    issuetype: { name: 'Sub-task' },
    status: { name: status },
    parent: { key: parent },
    labels: [],
  },
});

// The same behaviour as the in-memory tracker, through Jira's API shape and with paging forced.
trackerContract(
  'JiraTracker (fake Jira, page size 2)',
  async (given) => new JiraTracker(config(), credentials, { fetch: fakeJira(given, { pageSize: 2 }).fetch }),
  seed(),
);

describe('what it sends', () => {
  test('authenticates with basic auth and asks only for the fields it needs', async () => {
    const { jira, tracker } = make();
    await tracker.listSlices({});
    const call = jira.calls[0];
    expect(call?.headers.authorization).toBe(
      `Basic ${Buffer.from('bot@example.com:tok-secret').toString('base64')}`,
    );
    expect(call?.headers.accept).toBe('application/json');
    expect(call?.body.fields).toEqual([
      'summary',
      'status',
      'issuetype',
      'parent',
      'labels',
      'description',
      'updated',
      TEAM_FIELD,
    ]);
  });

  test('the slice query excludes released statuses by name and pages in key order, which edits cannot disturb', async () => {
    const { jira, tracker } = make();
    await tracker.listSlices({});
    expect(jira.calls[0]?.body.jql).toBe(
      'project = "CLAIM" AND issuetype = "Story" AND status NOT IN ("Released") ORDER BY key ASC',
    );
  });

  test('with no status mapped to released, nothing is excluded', async () => {
    const { released: _dropped, ...rest } = STAGE_TO_STATUS;
    const map = Object.fromEntries(Object.entries(rest).map(([stage, status]) => [status, stage]));
    const { jira, tracker } = make({}, { statusMap: map });
    await tracker.listSlices({});
    expect(jira.calls[0]?.body.jql).toBe('project = "CLAIM" AND issuetype = "Story" ORDER BY key ASC');
  });

  test('tasks for many slices are fetched with one query', async () => {
    const { jira, tracker } = make({ pageSize: 50 });
    await tracker.listTasksFor(['CLAIM-1', 'CLAIM-301']);
    expect(jira.calls).toHaveLength(1);
    expect(jira.calls[0]?.body.jql).toBe(
      'project = "CLAIM" AND issuetype = "Sub-task" AND parent IN ("CLAIM-1", "CLAIM-301") ORDER BY key ASC',
    );
  });

  test('no slices asked for means no request at all', async () => {
    const { jira, tracker } = make();
    expect(await tracker.listTasksFor([])).toEqual({ tasks: [], problems: [] });
    expect(jira.calls).toEqual([]);
  });

  test('keys that are not issue keys never reach Jira', async () => {
    const { jira, tracker } = make();
    expect(await tracker.getSlice('CLAIM-1" OR project = "X')).toBeNull();
    expect(await tracker.getSlice('../../myself')).toBeNull();
    expect(await tracker.getFeature('')).toBeNull();
    expect((await tracker.listTasksFor(['nope" OR 1=1', '../x'])).tasks).toEqual([]);
    expect(jira.calls).toEqual([]);
  });

  test('configured names are quoted safely in JQL', async () => {
    const { jira, tracker } = make(
      {},
      { issueTypes: { feature: 'Epic', slice: 'User "Story"', task: 'Sub-task' } },
    );
    await tracker.listSlices({});
    expect(jira.calls[0]?.body.jql).toContain('issuetype = "User \\"Story\\""');
  });
});

describe('what it reads', () => {
  test('times are normalised to UTC', async () => {
    const { tracker } = make();
    expect((await tracker.getSlice('CLAIM-1'))?.updatedAt).toBe('2026-11-20T22:45:00.000Z');
  });

  test('intent and examples come from the description', async () => {
    const { tracker } = make();
    const slice = await tracker.getSlice('CLAIM-1');
    expect(slice?.intent).toMatch(/^A policy holder can claim/);
    expect(slice?.examples.map((e) => e.id)).toEqual(['CLAIM-1-E1', 'CLAIM-1-E2']);
    expect(slice?.examples).toEqual(
      seed()
        .slices.find((s) => s.key === 'CLAIM-1')
        ?.examples.map((e, i) => ({ ...e, id: `CLAIM-1-E${i + 1}` })),
    );
  });

  test('a task takes its repo from a repo: label', async () => {
    const { tracker } = make();
    const { tasks } = await tracker.listTasks('CLAIM-1');
    expect(tasks.find((t) => t.key === 'CLAIM-13')?.repo).toBe('insurer/ios-app');
  });

  test('status names match whatever their letter case', async () => {
    const { tracker } = make({ extraIssues: [story('CLAIM-90', 'in dev')] });
    const found = (await tracker.listSlices({})).slices.find((s) => s.key === 'CLAIM-90');
    expect(found?.stage).toBe('in-build');
  });

  test('the team field may be a team object, an option, a plain string or a list', async () => {
    const { tracker } = make({
      extraIssues: [
        story('CLAIM-91', 'In Dev', { [TEAM_FIELD]: { value: 'claims' } }),
        story('CLAIM-92', 'In Dev', { [TEAM_FIELD]: 'claims' }),
        story('CLAIM-93', 'In Dev', { [TEAM_FIELD]: [{ name: 'claims' }, { name: 'other' }] }),
        story('CLAIM-94', 'In Dev', { [TEAM_FIELD]: 17 }),
      ],
    });
    const byKey = new Map((await tracker.listSlices({})).slices.map((s) => [s.key, s.owningTeam]));
    expect(byKey.get('CLAIM-91')).toBe('claims');
    expect(byKey.get('CLAIM-92')).toBe('claims');
    expect(byKey.get('CLAIM-93')).toBe('claims');
    expect(byKey.get('CLAIM-94')).toBeNull();
  });

  test('without a team field configured, no slice has a team and the field is not requested', async () => {
    const { jira, tracker } = make({}, { owningTeamField: null });
    const { slices } = await tracker.listSlices({});
    expect(slices.every((s) => s.owningTeam === null)).toBe(true);
    expect(jira.calls[0]?.body.fields).not.toContain(TEAM_FIELD);
  });

  test('a parent that is not a feature is not treated as one', async () => {
    const { tracker } = make({
      extraIssues: [
        story('CLAIM-95', 'In Dev', { parent: { key: 'CLAIM-1', fields: { issuetype: { name: 'Story' } } } }),
      ],
    });
    expect((await tracker.getSlice('CLAIM-95'))?.featureKey).toBeNull();
  });

  test('an issue of the wrong type is not a slice, and not a feature', async () => {
    const { tracker } = make();
    expect(await tracker.getSlice('CLAIM-11')).toBeNull(); // a sub-task
    expect(await tracker.getSlice('CLAIM-102')).toBeNull(); // an epic
    expect(await tracker.getSlice('CLAIM')).toBeNull(); // not an issue key
    expect(await tracker.getFeature('CLAIM-102')).toEqual({ key: 'CLAIM-102', title: 'Make a claim' });
    expect(await tracker.getFeature('CLAIM-1')).toBeNull(); // a story
  });

  test('a description that is missing, or an issue with missing fields, does not break the list', async () => {
    const { tracker } = make({
      extraIssues: [
        { key: 'CLAIM-96', fields: { issuetype: { name: 'Story' }, status: { name: 'In Dev' } } },
      ],
    });
    const found = (await tracker.listSlices({})).slices.find((s) => s.key === 'CLAIM-96');
    expect(found).toMatchObject({ title: '', intent: '', examples: [], featureKey: null, owningTeam: null });
    expect(found?.updatedAt).toBeNull();
  });
});

describe('what it reports instead of guessing', () => {
  test('slices in an unmapped status are hidden and counted, per status', async () => {
    const { tracker } = make({
      extraIssues: [story('CLAIM-80', 'In UAT'), story('CLAIM-81', 'In UAT'), story('CLAIM-82', 'Parked')],
    });
    const { slices, problems } = await tracker.listSlices({});
    expect(slices.some((s) => ['CLAIM-80', 'CLAIM-81', 'CLAIM-82'].includes(s.key))).toBe(false);
    expect(problems).toEqual([
      {
        code: 'unmapped_status',
        message: '2 slices are hidden: the Jira status "In UAT" is not mapped to a stage.',
      },
      {
        code: 'unmapped_status',
        message: '1 slice is hidden: the Jira status "Parked" is not mapped to a stage.',
      },
    ]);
  });

  test('hidden slices are counted for the team asked about, not for everyone', async () => {
    const { tracker } = make({
      extraIssues: [
        story('CLAIM-80', 'In UAT', { [TEAM_FIELD]: { name: 'claims' } }),
        story('CLAIM-81', 'In UAT', { [TEAM_FIELD]: { name: 'sales' } }),
      ],
    });
    expect((await tracker.listSlices({ owningTeam: 'claims' })).problems).toEqual([
      {
        code: 'unmapped_status',
        message: '1 slice is hidden: the Jira status "In UAT" is not mapped to a stage.',
      },
    ]);
  });

  test('tasks in an unmapped status are hidden and counted', async () => {
    const { tracker } = make({ pageSize: 50, extraIssues: [subtask('CLAIM-15', 'CLAIM-1', 'Blocked')] });
    const { tasks, problems } = await tracker.listTasks('CLAIM-1');
    expect(tasks).toHaveLength(4);
    expect(problems).toEqual([
      {
        code: 'unmapped_status',
        message: '1 task is hidden: the Jira status "Blocked" is not mapped to a stage.',
      },
    ]);
  });

  test('a single slice in an unmapped status is not returned as if it were somewhere', async () => {
    const { tracker } = make({ extraIssues: [story('CLAIM-80', 'In UAT')] });
    expect(await tracker.getSlice('CLAIM-80')).toBeNull();
  });

  test('more slices than the limit: the list is cut and says so', async () => {
    const { tracker } = make({ pageSize: 2 }, { maxSlices: 3 });
    const { slices, problems } = await tracker.listSlices({});
    expect(slices).toHaveLength(3);
    expect(problems).toEqual([
      {
        code: 'too_many_slices',
        message:
          'Only the 3 most recently updated slices are shown: Jira has more in flight than the configured limit.',
      },
    ]);
  });
});

describe('review findings', () => {
  test('a team sees its own slices even when other teams fill the limit', async () => {
    const others = [1, 2, 3, 4, 5].map((n) =>
      story(`CLAIM-${400 + n}`, 'In Dev', { [TEAM_FIELD]: { name: 'sales' } }),
    );
    const mine = [1, 2].map((n) =>
      story(`CLAIM-${900 + n}`, 'In Dev', { [TEAM_FIELD]: { name: 'night-shift' } }),
    );
    const { tracker } = make({ extraIssues: [...others, ...mine] }, { maxSlices: 2 });
    const { slices, problems } = await tracker.listSlices({ owningTeam: 'night-shift' });
    expect(slices.map((s) => s.key)).toEqual(['CLAIM-901', 'CLAIM-902']);
    expect(problems).toEqual([]);
  });

  test('when the list must be cut, the slices left out are the ones longest untouched, not the newest', async () => {
    const at = (day: number) => ({
      updated: `2026-11-${String(day).padStart(2, '0')}T10:00:00.000+1100`,
      [TEAM_FIELD]: { name: 'night-shift' },
    });
    const mine = [
      story('CLAIM-901', 'In Dev', at(1)),
      story('CLAIM-902', 'In Dev', at(21)),
      story('CLAIM-903', 'In Dev', at(22)),
      story('CLAIM-904', 'In Dev', at(20)),
    ];
    const { tracker } = make({ extraIssues: mine, pageSize: 2 }, { maxSlices: 3 });
    const { slices } = await tracker.listSlices({ owningTeam: 'night-shift' });
    // The newest work is kept, and the list is still in key order.
    expect(slices.map((s) => s.key)).toEqual(['CLAIM-902', 'CLAIM-903', 'CLAIM-904']);
  });

  test('a slice edited while the list is being paged is not lost from it', async () => {
    const mine = [1, 2, 3, 4, 5].map((n) =>
      story(`CLAIM-${900 + n}`, 'In Dev', {
        updated: `2026-11-${String(10 + n).padStart(2, '0')}T10:00:00.000+1100`,
        [TEAM_FIELD]: { name: 'night-shift' },
      }),
    );
    const jira = fakeJira(seed(), { extraIssues: mine, pageSize: 2 });
    let searches = 0;
    const tracker = new JiraTracker(config(), credentials, {
      fetch: (input, init) => {
        // After the first page, someone edits the slice that was longest untouched.
        if (String(input).endsWith('/search/jql') && searches++ === 1) {
          const edited = jira.issue('CLAIM-901');
          if (edited) edited.fields.updated = '2026-11-22T10:00:00.000+1100';
        }
        return jira.fetch(input, init);
      },
    });
    const { slices } = await tracker.listSlices({ owningTeam: 'night-shift' });
    expect(slices.map((s) => s.key)).toEqual([
      'CLAIM-901',
      'CLAIM-902',
      'CLAIM-903',
      'CLAIM-904',
      'CLAIM-905',
    ]);
  });

  test('a team with more slices than the limit is told its own list was cut', async () => {
    const mine = [1, 2, 3].map((n) =>
      story(`CLAIM-${900 + n}`, 'In Dev', { [TEAM_FIELD]: { name: 'night-shift' } }),
    );
    const { tracker } = make({ extraIssues: mine }, { maxSlices: 2 });
    const { slices, problems } = await tracker.listSlices({ owningTeam: 'night-shift' });
    expect(slices.map((s) => s.key)).toEqual(['CLAIM-901', 'CLAIM-902']);
    expect(problems).toEqual([
      {
        code: 'too_many_slices',
        message:
          'Only the 2 most recently updated slices are shown: Jira has more in flight than the configured limit.',
      },
    ]);
  });

  test('issues in other projects are never read, even by key', async () => {
    const { jira, tracker } = make({
      extraIssues: [
        story('SECRET-9', 'In Dev'),
        {
          key: 'SECRET-1',
          fields: { summary: 'Hidden epic', issuetype: { name: 'Epic' }, status: { name: 'Open' } },
        },
      ],
    });
    expect(await tracker.getSlice('SECRET-9')).toBeNull();
    expect(await tracker.getFeature('SECRET-1')).toBeNull();
    expect((await tracker.listTasksFor(['SECRET-9'])).tasks).toEqual([]);
    expect(jira.calls).toEqual([]);
  });

  test('the project key and issue types match whatever their letter case', async () => {
    const { tracker } = make({}, { issueTypes: { feature: 'epic', slice: 'story', task: 'sub-task' } });
    expect((await tracker.getSlice('claim-1'))?.key).toBe('CLAIM-1');
    expect((await tracker.getFeature('CLAIM-102'))?.title).toBe('Make a claim');
  });

  test('a description with broken structure costs that slice its text, not the list', async () => {
    const deep: Record<string, unknown> = { type: 'doc', content: [] };
    let node = deep;
    for (let i = 0; i < 2000; i += 1) {
      const child = { type: 'bulletList', content: [] as unknown[] };
      (node.content as unknown[]).push(child);
      node = child;
    }
    const { tracker } = make({
      extraIssues: [
        story('CLAIM-70', 'In Dev', {
          description: {
            type: 'doc',
            content: [null, 7, 'x', { type: 'paragraph', content: [null, { type: 'text', text: 'kept' }] }],
          },
        }),
        story('CLAIM-71', 'In Dev', { description: deep }),
      ],
    });
    const { slices } = await tracker.listSlices({});
    expect(slices.find((s) => s.key === 'CLAIM-70')?.intent).toBe('kept');
    expect(slices.find((s) => s.key === 'CLAIM-71')?.intent).toBe('');
  });

  test('an absurdly large page is an outage, not a crash', async () => {
    const issues = Array.from({ length: 5001 }, (_, i) => ({ key: `CLAIM-${i + 1}`, fields: {} }));
    const tracker = new JiraTracker(config(), credentials, {
      fetch: (async () => new Response(JSON.stringify({ issues }), { status: 200 })) as typeof fetch,
    });
    await expect(tracker.listSlices({})).rejects.toBeInstanceOf(PortUnavailableError);
  });

  test('a page marked as the last one ends the search even if it carries a token', async () => {
    let calls = 0;
    const tracker = new JiraTracker(config(), credentials, {
      fetch: (async () => {
        calls += 1;
        return new Response(JSON.stringify({ issues: [], isLast: true, nextPageToken: 'again' }), {
          status: 200,
        });
      }) as typeof fetch,
    });
    expect((await tracker.listSlices({})).slices).toEqual([]);
    expect(calls).toBe(1);
  });

  test('a key Jira repeats is listed once', async () => {
    const { tracker } = make({
      pageSize: 50,
      extraIssues: [story('CLAIM-60', 'In Dev'), story('CLAIM-60', 'In Dev')],
    });
    const keys = (await tracker.listSlices({})).slices.map((s) => s.key);
    expect(keys.filter((k) => k === 'CLAIM-60')).toHaveLength(1);
  });

  test('a task whose parent was not asked for is not returned', async () => {
    const stray = (
      (): typeof fetch => async () =>
        new Response(
          JSON.stringify({
            issues: [subtask('CLAIM-500', 'CLAIM-999', 'In Dev'), subtask('CLAIM-501', 'CLAIM-1', 'In Dev')],
          }),
          { status: 200 },
        )
    )();
    const tracker = new JiraTracker(config(), credentials, { fetch: stray });
    expect((await tracker.listTasksFor(['CLAIM-1'])).tasks.map((t) => t.key)).toEqual(['CLAIM-501']);
  });

  test("Jira's explanation of a rejected query is kept short", async () => {
    const { jira, tracker } = make();
    jira.failNext(400, { errorMessages: ['x'.repeat(100_000)] });
    const error = await tracker.listSlices({}).catch((e: unknown) => e);
    expect(String((error as Error).cause).length).toBeLessThan(700);
  });

  test('the names of the credential variables must look like variable names, so a pasted secret is refused', () => {
    expect(() => config({ auth: { emailEnv: 'bot@example.com', tokenEnv: 'JIRA_TOKEN' } })).toThrow();
    let message = '';
    try {
      config({ auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'ATATT3xFAKE-SECRET=1234' } });
    } catch (error) {
      message = String(error);
    }
    expect(message).toMatch(/environment variable/);
    expect(message).not.toContain('ATATT3xFAKE');
  });

  test('status names are trimmed, and a name mapped twice is refused', () => {
    expect(config({ statusMap: { ' In Dev ': 'in-build' } }).statusMap).toEqual({ 'In Dev': 'in-build' });
    expect(() => config({ statusMap: { 'In Dev': 'in-build', ' in dev': 'ready' } })).toThrow(
      /mapped more than once/,
    );
  });
});

describe('when Jira is not there', () => {
  test.each([401, 403, 429, 500, 503] as const)(
    'HTTP %i is an outage, with the reason kept for the log only',
    async (status) => {
      const { jira, tracker } = make();
      jira.failNext(status);
      const error = await tracker.listSlices({}).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PortUnavailableError);
      expect((error as Error).message).toBe('tracker is unavailable');
      expect(String((error as Error).cause)).toContain(`Jira answered ${status}`);
      expect(String((error as Error).cause)).not.toContain('tok-secret');
    },
  );

  test("a rejected query (HTTP 400) is an outage whose cause carries Jira's explanation", async () => {
    const { jira, tracker } = make();
    jira.failNext(400, { errorMessages: ["The value 'Story' does not exist for the field 'issuetype'."] });
    const error = await tracker.listSlices({}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PortUnavailableError);
    expect(String((error as Error).cause)).toContain("does not exist for the field 'issuetype'");
  });

  test('a network failure is an outage', async () => {
    const { jira, tracker } = make();
    jira.failNext('network');
    await expect(tracker.getSlice('CLAIM-1')).rejects.toBeInstanceOf(PortUnavailableError);
  });

  test('a response that is not JSON is an outage, not a crash', async () => {
    const tracker = new JiraTracker(config(), credentials, {
      fetch: (async () => new Response('<html>login</html>', { status: 200 })) as typeof fetch,
    });
    await expect(tracker.listSlices({})).rejects.toBeInstanceOf(PortUnavailableError);
  });

  test('a request that hangs is abandoned after the timeout', async () => {
    const hanging = ((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      })) as typeof fetch;
    const tracker = new JiraTracker(config({ timeoutMs: 20 }), credentials, { fetch: hanging });
    const error = await tracker.listSlices({}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PortUnavailableError);
    expect(String((error as Error).cause)).toContain('the request timed out');
  });

  test('a page token that never ends does not loop for ever', async () => {
    const endless = (async () =>
      new Response(JSON.stringify({ issues: [], nextPageToken: 'again' }), { status: 200 })) as typeof fetch;
    const tracker = new JiraTracker(config(), credentials, { fetch: endless });
    await expect(tracker.listSlices({})).rejects.toBeInstanceOf(PortUnavailableError);
  });
});

describe('config', () => {
  test('defaults: Epic, Story, Sub-task; repo: labels; 500 slices; 15 seconds', () => {
    const c = config();
    expect(c.issueTypes).toEqual({ feature: 'Epic', slice: 'Story', task: 'Sub-task' });
    expect(c.repoLabelPrefix).toBe('repo:');
    expect(c.maxSlices).toBe(500);
    expect(c.timeoutMs).toBe(15000);
  });
  test('the base URL must be https and carry no path or credentials', () => {
    for (const baseUrl of [
      'http://example.atlassian.net',
      'https://user:pw@example.atlassian.net',
      'https://example.atlassian.net/jira',
      'not a url',
    ]) {
      expect(() => config({ baseUrl })).toThrow();
    }
    expect(config({ baseUrl: 'https://example.atlassian.net/' }).baseUrl).toBe(
      'https://example.atlassian.net',
    );
  });
  test('the status map must not be empty, must name real stages, and must not map one status twice', () => {
    expect(() => config({ statusMap: {} })).toThrow();
    expect(() => config({ statusMap: { 'In Dev': 'in dev' } })).toThrow();
    expect(() => config({ statusMap: { 'In Dev': 'in-build', 'in dev': 'ready' } })).toThrow(/in dev/i);
  });
  test('unknown settings are rejected', () => {
    expect(() => config({ statusMapp: {} })).toThrow();
  });
});
