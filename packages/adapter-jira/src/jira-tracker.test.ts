import { sampleData } from '@rangefinder-dev/adapter-memory';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { trackerContract } from '@rangefinder-dev/testing';
import { describe, expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
import { JiraTracker } from './jira-tracker.js';
import { fakeJira, type JiraIssue, STAGE_TO_STATUS, TEAM_FIELD } from './test-support/fake-jira.js';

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

function make(options: Parameters<typeof fakeJira>[1] = {}, overrides: Record<string, unknown> = {}) {
  const jira = fakeJira(sampleData(), options);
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
trackerContract('JiraTracker (fake Jira, page size 2)', async (seed) => {
  const jira = fakeJira(seed, { pageSize: 2 });
  return new JiraTracker(config(), credentials, { fetch: jira.fetch });
});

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

  test('the slice query excludes released statuses by name and orders by key', async () => {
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
    await tracker.listTasksFor(['CLAIM-1', 'QUOTE-1']);
    expect(jira.calls).toHaveLength(1);
    expect(jira.calls[0]?.body.jql).toBe(
      'project = "CLAIM" AND issuetype = "Sub-task" AND parent IN ("CLAIM-1", "QUOTE-1") ORDER BY key ASC',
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
      sampleData()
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
    expect(await tracker.getSlice('CLAIM')).toBeNull(); // an epic, and not an issue key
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
    expect(found?.updatedAt).toMatch(/Z$/);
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
        message: 'Only the first 3 slices are shown: Jira has more in flight than the configured limit.',
      },
    ]);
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
