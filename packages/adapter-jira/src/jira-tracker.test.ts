import { sampleData } from '@rangefinder-dev/adapter-memory';
import { SliceSchema } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { trackerContract } from '@rangefinder-dev/testing';
import { describe, expect, test } from 'vitest';
import { issueTypesOf, JiraTrackerConfigSchema } from './config.js';
import { JiraTracker } from './jira-tracker.js';
import {
  blockedByLink,
  FLAG_FIELD,
  fakeJira,
  type JiraIssue,
  RANK_FIELD,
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
    // Named, so that these tests cost no look through the fields list: jira-rank.test.ts has those.
    rankField: RANK_FIELD,
    ...overrides,
  });

const credentials = { email: 'bot@example.com', token: 'tok-secret' };
/** Where the configured site shows an issue. */
const at = (key: string) => `https://example.atlassian.net/browse/${key}`;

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
    // Jira Software ranks every issue. Any rank will do here: the order is not what these tests are about.
    [RANK_FIELD]: `0|r${key.replace(/\D/g, '').padStart(5, '0')}:`,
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
// The rank field is not named here: every tracker of this suite finds it in the fields list, as a
// site set up from the example config does.
trackerContract(
  'JiraTracker (fake Jira, page size 2, the rank field found)',
  async (given) =>
    new JiraTracker(config({ rankField: null, defects: {} }), credentials, {
      fetch: fakeJira(given, { pageSize: 2 }).fetch,
    }),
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
      'issuelinks',
      TEAM_FIELD,
      RANK_FIELD,
    ]);
  });

  test('tasks are asked for with their links, and the flag field only when one is configured', async () => {
    const plain = make();
    await plain.tracker.listTasks('CLAIM-1');
    expect(plain.jira.calls[0]?.body.fields).toEqual([
      'summary',
      'status',
      'issuetype',
      'parent',
      'labels',
      'issuelinks',
    ]);
    const flagged = make({}, { flaggedField: FLAG_FIELD });
    await flagged.tracker.listTasks('CLAIM-1');
    await flagged.tracker.listSlices({});
    expect(flagged.jira.calls[0]?.body.fields).toContain(FLAG_FIELD);
    expect(flagged.jira.calls[1]?.body.fields).toContain(FLAG_FIELD);
  });

  test('the slice query excludes released statuses by name and pages in key order, which edits cannot disturb', async () => {
    const { jira, tracker } = make();
    await tracker.listSlices({});
    expect(jira.calls[0]?.body.jql).toBe(
      'project = "CLAIM" AND issuetype = "Story" AND status NOT IN ("Released", "Closed") ORDER BY key ASC',
    );
  });

  test('with no status mapped to released or closed, nothing is excluded', async () => {
    const { released: _dropped, closed: _too, ...rest } = STAGE_TO_STATUS;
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

describe('scope: which tickets are relevant', () => {
  const BASE = 'project = "CLAIM" AND issuetype = "Story" AND status NOT IN ("Released", "Closed")';
  const sent = async (scope: unknown, options: Parameters<typeof fakeJira>[1] = {}) => {
    const { jira, tracker } = make(options, { scope });
    const list = await tracker.listSlices({});
    return { jql: jira.calls[0]?.body.jql as string, list, jira, tracker };
  };

  test('with no scope, or an empty one, the query is what it always was', async () => {
    const { jira, tracker } = make();
    await tracker.listSlices({});
    expect(jira.calls[0]?.body.jql).toBe(`${BASE} ORDER BY key ASC`);
    expect((await sent({})).jql).toBe(`${BASE} ORDER BY key ASC`);
    expect(config().scope).toBeUndefined();
  });

  /** The refusal as the config loader words it: the setting's path, then why. */
  const refusal = (scope: unknown): string => {
    const parsed = JiraTrackerConfigSchema.safeParse({ ...config(), statusMap, scope });
    if (parsed.success) return '';
    return parsed.error.issues.map((i) => `${['tracker', ...i.path].join('.')}: ${i.message}`).join('; ');
  };

  test("the operator's clause is appended inside its own parentheses, before the adapter's ordering", async () => {
    const clause = 'sprint in openSprints() OR updated >= -30d';
    const all = (await make().tracker.listSlices({})).slices.map((s) => s.key);
    const wanted = all[1] as string;
    expect(all.length).toBeGreaterThan(2);
    const { jql, list } = await sent(
      { jql: clause },
      { scopeClauses: { [clause]: (issue) => issue.key === wanted } },
    );
    expect(jql).toBe(`${BASE} AND (${clause}) ORDER BY key ASC`);
    expect(list.slices.map((s) => s.key)).toEqual([wanted]);
  });

  test('a label is asked for as a quoted string', async () => {
    const extraIssues = [
      story('CLAIM-900', 'In Dev', { labels: ['team-now'] }),
      story('CLAIM-901', 'In Dev', { labels: ['old'] }),
    ];
    const { jql, list } = await sent({ label: 'team-now' }, { extraIssues });
    expect(jql).toBe(`${BASE} AND labels = "team-now" ORDER BY key ASC`);
    expect(list.slices.map((s) => s.key)).toEqual(['CLAIM-900']);
    expect((await sent({ label: 'a"b\\c' })).jql).toContain('labels = "a\\"b\\\\c"');
  });

  test('features are asked for as the parents, by key', async () => {
    const { jql, list } = await sent({ features: ['claim-102', 'OTHER-7'] });
    expect(jql).toBe(`${BASE} AND parent IN ("CLAIM-102", "OTHER-7") ORDER BY key ASC`);
    expect(list.slices.length).toBeGreaterThan(0);
    expect(list.slices.every((s) => s.featureKey === 'CLAIM-102')).toBe(true);
  });

  test('all parts are combined with AND, the free clause last', async () => {
    const { jql } = await sent(
      { jql: 'updated >= -30d', label: 'now', features: ['CLAIM-102'] },
      { scopeClauses: { 'updated >= -30d': () => true } },
    );
    expect(jql).toBe(
      `${BASE} AND labels = "now" AND parent IN ("CLAIM-102") AND (updated >= -30d) ORDER BY key ASC`,
    );
  });

  test('one slice fetched by its key is not scoped, and neither are tasks', async () => {
    const { jira, tracker } = make({}, { scope: { label: 'nothing-has-this', features: ['OTHER-1'] } });
    expect((await tracker.listSlices({})).slices).toEqual([]);
    expect((await tracker.getSlice('CLAIM-301'))?.key).toBe('CLAIM-301');
    await tracker.listTasks('CLAIM-301');
    expect(jira.calls.at(-1)?.body.jql).not.toContain('nothing-has-this');
  });

  test('a clause Jira refuses is an outage whose cause names tracker.scope.jql', async () => {
    const { tracker } = make({}, { scope: { jql: 'sprint in nowhere()' } });
    const error = await tracker.listSlices({}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PortUnavailableError);
    const cause = String((error as Error).cause);
    expect(cause).toContain('Jira answered 400');
    expect(cause).toContain('tracker.scope.jql');
  });

  test('a refused query does not blame the scope when no clause is set, nor for anything but a 400', async () => {
    const plain = make({}, { scope: { label: 'now' } });
    plain.jira.failNext(400, { errorMessages: ['no'] });
    const first = await plain.tracker.listSlices({}).catch((e: unknown) => e);
    expect(String((first as Error).cause)).not.toContain('tracker.scope');
    const scoped = make({}, { scope: { jql: 'updated >= -30d' } });
    scoped.jira.failNext(500);
    const second = await scoped.tracker.listSlices({}).catch((e: unknown) => e);
    expect(String((second as Error).cause)).not.toContain('tracker.scope');
    // Tasks are not scoped, so a refusal there is not the clause's doing.
    scoped.jira.failNext(400, { errorMessages: ['no'] });
    const third = await scoped.tracker.listTasks('CLAIM-301').catch((e: unknown) => e);
    expect(String((third as Error).cause)).not.toContain('tracker.scope');
  });

  test.each([
    ['ORDER BY', 'updated >= -30d ORDER BY created'],
    ['order by in any case', 'updated >= -30d oRdEr   bY created'],
    ['a closing parenthesis too many', 'updated >= -30d) OR (project = OTHER'],
    ['an unclosed parenthesis', 'sprint in openSprints('],
    ['an unclosed double quote', 'summary ~ "open'],
    ['an unclosed single quote', "summary ~ 'open"],
    ['a quote left open by an escape', 'summary ~ "open\\"'],
    ['two lines', 'updated >= -30d\nOR project = OTHER'],
    ['a control character', 'updated >= -30d\u0000'],
    ['nothing', ''],
    ['only spaces', '   '],
    ['more than 1000 characters', `summary ~ "${'x'.repeat(1000)}"`],
  ])('the clause is refused for %s, naming the setting', (_why, jql) => {
    expect(refusal({ jql })).toMatch(/^tracker\.scope\.jql: /);
  });

  test('what looks like a break-out inside a quoted string is only text', () => {
    for (const jql of [
      'summary ~ "a) order by (b"',
      "summary ~ 'it\\'s (fine'",
      '(a = 1 OR b = 2) AND c = "\\""',
    ]) {
      expect(config({ scope: { jql } }).scope?.jql).toBe(jql);
    }
    expect(config({ scope: { jql: '  updated >= -30d  ' } }).scope?.jql).toBe('updated >= -30d');
  });

  test('a refused clause is not echoed back in the error', () => {
    const error = refusal({ jql: 'token = hunter2 ORDER BY key' });
    expect(error).toContain('tracker.scope.jql');
    expect(error).not.toContain('hunter2');
  });

  test('a label is one word; feature keys are issue keys, 1 to 200 of them; nothing else is known', () => {
    for (const label of ['', 'two words', 'tab\there', 'x'.repeat(256)]) {
      expect(() => config({ scope: { label } })).toThrow();
    }
    for (const features of [[], ['CLAIM'], ['CLAIM-'], ['12'], ['CLAIM-1" OR 1=1'], [7]]) {
      expect(() => config({ scope: { features } })).toThrow();
    }
    expect(() =>
      config({ scope: { features: Array.from({ length: 201 }, (_, n) => `CLAIM-${n + 1}`) } }),
    ).toThrow();
    expect(config({ scope: { features: ['claim-9', 'CLAIM-9'] } }).scope?.features).toEqual(['CLAIM-9']);
    expect(() => config({ scope: { sprint: 'open' } })).toThrow();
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
    expect(await tracker.getFeature('CLAIM-102')).toEqual({
      key: 'CLAIM-102',
      title: 'Make a claim',
      url: at('CLAIM-102'),
    });
    expect(await tracker.getFeature('CLAIM-1')).toBeNull(); // a story
  });

  test('a feature carries its owning team where the epic has one, and none where it has not', async () => {
    const epic = (key: string, extra: Record<string, unknown>): JiraIssue => ({
      key,
      fields: { summary: 'An epic', issuetype: { name: 'Epic' }, status: { name: 'In Progress' }, ...extra },
    });
    const { tracker } = make({
      extraIssues: [
        epic('CLAIM-201', { [TEAM_FIELD]: { value: 'claims' } }),
        epic('CLAIM-202', { [TEAM_FIELD]: null }),
      ],
    });
    expect((await tracker.getFeature('CLAIM-201'))?.owningTeam).toBe('claims');
    expect(await tracker.getFeature('CLAIM-202')).not.toHaveProperty('owningTeam');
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
        status: 'In UAT',
        count: 2,
        of: 'slice',
      },
      {
        code: 'unmapped_status',
        message: '1 slice is hidden: the Jira status "Parked" is not mapped to a stage.',
        status: 'Parked',
        count: 1,
        of: 'slice',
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
        status: 'In UAT',
        count: 1,
        of: 'slice',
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
        status: 'Blocked',
        count: 1,
        of: 'task',
        sliceKeys: ['CLAIM-1'],
      },
    ]);
  });

  test('hidden tasks say which slices they belong to, when asked about several', async () => {
    const { tracker } = make({
      pageSize: 50,
      extraIssues: [
        subtask('CLAIM-15', 'CLAIM-1', 'Blocked'),
        subtask('CLAIM-16', 'CLAIM-1', 'Blocked'),
        subtask('CLAIM-25', 'CLAIM-2', 'Blocked'),
      ],
    });
    const { problems } = await tracker.listTasksFor(['CLAIM-1', 'CLAIM-2', 'CLAIM-3']);
    expect(problems).toEqual([
      {
        code: 'unmapped_status',
        message: '3 tasks are hidden: the Jira status "Blocked" is not mapped to a stage.',
        status: 'Blocked',
        count: 3,
        of: 'task',
        sliceKeys: ['CLAIM-1', 'CLAIM-2'],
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

describe('statuses that are not stages', () => {
  const blockedStatus = (status: string) => ({ key: null, title: `In the "${status}" status`, url: null });

  test('tickets in an ignored status are left out by the query itself, and are never reported', async () => {
    const { jira, tracker } = make(
      {
        pageSize: 50,
        extraIssues: [
          story('CLAIM-80', 'Bin'),
          story('CLAIM-81', "won't do"),
          subtask('CLAIM-15', 'CLAIM-1', 'BIN'),
        ],
      },
      { ignoreStatuses: ['Bin', "Won't do"] },
    );
    const { slices, problems } = await tracker.listSlices({});
    expect(jira.calls[0]?.body.jql).toBe(
      'project = "CLAIM" AND issuetype = "Story" AND status NOT IN ("Released", "Closed", "Bin", "Won\'t do") ORDER BY key ASC',
    );
    expect(slices.some((s) => s.key === 'CLAIM-80' || s.key === 'CLAIM-81')).toBe(false);
    expect(problems).toEqual([]);

    const listed = await tracker.listTasks('CLAIM-1');
    expect(jira.calls.at(-1)?.body.jql).toBe(
      'project = "CLAIM" AND issuetype = "Sub-task" AND status NOT IN ("Bin", "Won\'t do") AND parent IN ("CLAIM-1") ORDER BY key ASC',
    );
    expect(listed.tasks).toHaveLength(4);
    expect(listed.problems).toEqual([]);
  });

  test('with nothing ignored, the task query is what it always was', async () => {
    const { jira, tracker } = make();
    await tracker.listTasks('CLAIM-1');
    expect(jira.calls[0]?.body.jql).toBe(
      'project = "CLAIM" AND issuetype = "Sub-task" AND parent IN ("CLAIM-1") ORDER BY key ASC',
    );
  });

  test('an ignored status is quoted safely in JQL', async () => {
    const { jira, tracker } = make({}, { ignoreStatuses: ['The "Bin" \\ one'] });
    await tracker.listSlices({});
    expect(jira.calls[0]?.body.jql).toContain(
      'status NOT IN ("Released", "Closed", "The \\"Bin\\" \\\\ one")',
    );
  });

  test('a ticket in an ignored status that Jira returns anyway is still left out, and not counted', async () => {
    // A site that answers a query more loosely than asked must not bring the ticket back.
    const page = {
      issues: [story('CLAIM-80', 'bin'), story('CLAIM-81', 'In Dev')],
      isLast: true,
    };
    const fetch = (async () =>
      new Response(JSON.stringify(page), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof globalThis.fetch;
    const tracker = new JiraTracker(config({ ignoreStatuses: ['Bin'] }), credentials, { fetch });
    const { slices, problems } = await tracker.listSlices({});
    expect(slices.map((s) => s.key)).toEqual(['CLAIM-81']);
    expect(problems).toEqual([]);
  });

  test('one slice asked for by key while in an ignored status is not found, as in an unmapped one', async () => {
    const { tracker } = make({ extraIssues: [story('CLAIM-80', 'Bin')] }, { ignoreStatuses: ['bin'] });
    expect(await tracker.getSlice('CLAIM-80')).toBeNull();
  });

  test('a slice in a blocked status is shown as blocked, in the stage configured for it', async () => {
    const { tracker } = make(
      { extraIssues: [story('CLAIM-80', 'Blocked'), story('CLAIM-81', 'ON HOLD')] },
      { blockedStatuses: ['blocked', 'On hold'] },
    );
    const { slices, problems } = await tracker.listSlices({});
    const blocked = slices.find((s) => s.key === 'CLAIM-80');
    expect(blocked?.stage).toBe('in-build');
    expect(blocked?.blockers).toEqual([blockedStatus('Blocked')]);
    expect(slices.find((s) => s.key === 'CLAIM-81')?.blockers).toEqual([blockedStatus('ON HOLD')]);
    expect(problems).toEqual([]);
    expect(SliceSchema.safeParse(blocked).success).toBe(true);
    expect((await tracker.getSlice('CLAIM-80'))?.blockers).toEqual([blockedStatus('Blocked')]);
  });

  test('blockedStage says which stage that is', async () => {
    const { tracker } = make(
      { extraIssues: [story('CLAIM-80', 'Blocked')] },
      { blockedStatuses: ['Blocked'], blockedStage: 'in-testing' },
    );
    expect((await tracker.getSlice('CLAIM-80'))?.stage).toBe('in-testing');
  });

  test('a task in a blocked status is blocked too, and counted as a task, not hidden', async () => {
    const { tracker } = make(
      { pageSize: 50, extraIssues: [subtask('CLAIM-15', 'CLAIM-1', 'Blocked')] },
      { blockedStatuses: ['Blocked'] },
    );
    const { tasks, problems } = await tracker.listTasks('CLAIM-1');
    expect(problems).toEqual([]);
    const task = tasks.find((t) => t.key === 'CLAIM-15');
    expect(task?.stage).toBe('in-build');
    expect(task?.blockers).toEqual([blockedStatus('Blocked')]);
  });

  test('the status is one blocker alongside the links and the flag, and is never the one cut', async () => {
    const links = [blockedByLink('CLAIM-77', 'Agree the data retention period')];
    const { tracker } = make(
      { extraIssues: [story('CLAIM-80', 'Blocked', { issuelinks: links, [FLAG_FIELD]: [{ value: 'x' }] })] },
      { blockedStatuses: ['Blocked'], flaggedField: FLAG_FIELD },
    );
    expect((await tracker.getSlice('CLAIM-80'))?.blockers).toEqual([
      blockedStatus('Blocked'),
      { key: 'CLAIM-77', title: 'Agree the data retention period', url: at('CLAIM-77') },
      { key: null, title: 'Flagged in Jira', url: null },
    ]);

    const many = Array.from({ length: 500 }, (_, i) => blockedByLink(`CLAIM-${1000 + i}`, `Blocker ${i}`));
    const crowded = make(
      { extraIssues: [story('CLAIM-80', 'Blocked', { issuelinks: many })] },
      { blockedStatuses: ['Blocked'] },
    );
    const slice = await crowded.tracker.getSlice('CLAIM-80');
    expect(slice?.blockers).toHaveLength(20);
    expect(slice?.blockers[0]).toEqual(blockedStatus('Blocked'));
    expect(SliceSchema.safeParse(slice).success).toBe(true);
  });

  test('the two lists default to empty, are trimmed, and a name given twice is kept once', () => {
    const plain = config();
    expect(plain.ignoreStatuses).toEqual([]);
    expect(plain.blockedStatuses).toEqual([]);
    expect(plain.blockedStage).toBe('in-build');
    expect(config({ ignoreStatuses: [' Bin ', 'bin', "Won't do"] }).ignoreStatuses).toEqual([
      'Bin',
      "Won't do",
    ]);
  });

  test('a status may be in only one of statusMap, ignoreStatuses and blockedStatuses', () => {
    expect(() => config({ ignoreStatuses: ['in dev'] })).toThrow(
      /in dev.{1,3} is in both statusMap and ignoreStatuses/,
    );
    expect(() => config({ blockedStatuses: ['In Dev'] })).toThrow(
      /In Dev.{1,3} is in both statusMap and blockedStatuses/,
    );
    expect(() => config({ ignoreStatuses: ['Bin'], blockedStatuses: ['BIN'] })).toThrow(
      /BIN.{1,3} is in both ignoreStatuses and blockedStatuses/,
    );
  });

  test('the lists are bounded, a blank name is refused, and a blocked stage must be a stage in flight', () => {
    expect(() => config({ ignoreStatuses: [''] })).toThrow();
    expect(() => config({ ignoreStatuses: ['  '] })).toThrow();
    expect(() => config({ blockedStatuses: ['x'.repeat(256)] })).toThrow();
    expect(() => config({ ignoreStatuses: Array.from({ length: 101 }, (_, i) => `S${i}`) })).toThrow();
    expect(() => config({ ignoreStatuses: ['two\nlines'] })).toThrow();
    expect(() => config({ blockedStage: 'somewhere' })).toThrow();
    expect(() => config({ blockedStage: 'released' })).toThrow(/released/);
  });
});

describe('links out', () => {
  test('a slice, its feature and its tasks each say where they live in Jira', async () => {
    const { tracker } = make();
    const slice = await tracker.getSlice('CLAIM-1');
    expect(slice?.url).toBe(at('CLAIM-1'));
    expect((await tracker.listSlices({})).slices.map((s) => s.url)).toEqual(
      (await tracker.listSlices({})).slices.map((s) => at(s.key)),
    );
    expect((await tracker.getFeature('CLAIM-102'))?.url).toBe(at('CLAIM-102'));
    const { tasks } = await tracker.listTasks('CLAIM-1');
    expect(tasks.length).toBeGreaterThan(0);
    for (const task of tasks) expect(task.url).toBe(at(task.key));
  });

  test('a blocker with a ticket links to it, in another project too; a flag has nowhere to go', async () => {
    const issue = story('CLAIM-900', 'In Dev', {
      issuelinks: [blockedByLink('CLAIM-77', 'A ticket'), blockedByLink('PLAT-88', 'Signing certificate')],
      [FLAG_FIELD]: [{ value: 'Impediment' }],
    });
    const { tracker } = make({ extraIssues: [issue] }, { flaggedField: FLAG_FIELD });
    expect((await tracker.getSlice('CLAIM-900'))?.blockers).toEqual([
      { key: 'CLAIM-77', title: 'A ticket', url: at('CLAIM-77') },
      { key: 'PLAT-88', title: 'Signing certificate', url: at('PLAT-88') },
      { key: null, title: 'Flagged in Jira', url: null },
    ]);
  });

  test('the address is built from the configured site and the key, never from text in the issue', async () => {
    const issue = story('CLAIM-900', 'In Dev', {
      self: 'https://evil.example/rest/api/3/issue/1',
      url: 'javascript:alert(1)',
      summary: 'https://evil.example/browse/CLAIM-900',
      description: 'See https://evil.example/browse/X-1',
    });
    const { tracker } = make({ extraIssues: [{ ...issue, self: 'https://evil.example/x' } as JiraIssue] });
    const slice = await tracker.getSlice('CLAIM-900');
    expect(slice?.url).toBe(at('CLAIM-900'));
    expect(SliceSchema.safeParse(slice).success).toBe(true);
  });

  test('a key that is not shaped like a key gets no address at all', async () => {
    // Jira would not send these; a stand-in for it, or something between us and it, might.
    const odd = ['CLAIM-1/../../x', 'CLAIM-1?x=y', 'CLAIM-1#frag', 'CLAIM-../../secure/admin', 'CLAIM-9 9'];
    for (const key of odd) {
      const { tracker } = make({ extraIssues: [story(key, 'In Dev')] });
      const found = (await tracker.listSlices({})).slices.find((s) => s.key === key);
      expect(found).toBeDefined();
      expect(found?.url).toBeNull();
      expect(SliceSchema.safeParse(found).success).toBe(true);
    }
  });
});

describe('the intent with its structure', () => {
  const t = (text: string) => ({ type: 'text', text });
  const p = (text: string) => ({ type: 'paragraph', content: [t(text)] });

  test('the blocks are the description up to its examples; the intent text is as it was', async () => {
    const description = {
      type: 'doc',
      version: 1,
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [t('Why')] },
        p('Members lose receipts.'),
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [p('one item')] },
            { type: 'listItem', content: [p('one photo')] },
          ],
        },
        { type: 'heading', attrs: { level: 2 }, content: [t('Examples')] },
        p('Given a member'),
        p('When they claim'),
        p('Then it is lodged'),
      ],
    };
    const { tracker } = make({ extraIssues: [story('CLAIM-900', 'In Dev', { description })] });
    const slice = await tracker.getSlice('CLAIM-900');
    expect(slice?.intent).toBe('Why\nMembers lose receipts.\none item\none photo\nExamples');
    expect(slice?.examples).toHaveLength(1);
    expect(slice?.intentBlocks).toEqual([
      { type: 'heading', level: 2, text: 'Why' },
      { type: 'paragraph', text: 'Members lose receipts.' },
      {
        type: 'list',
        ordered: false,
        items: [
          { text: 'one item', depth: 0 },
          { text: 'one photo', depth: 0 },
        ],
      },
    ]);
    const listed = (await tracker.listSlices({})).slices.find((s) => s.key === 'CLAIM-900');
    expect(listed?.intentBlocks).toEqual(slice?.intentBlocks);
  });

  test('no description gives no blocks, and a hostile one still gives a slice that fits the schema', async () => {
    let deep: Record<string, unknown> = { type: 'paragraph', content: [t('bottom')] };
    // As deep and as large as the stand-in for Jira can carry; the reader's own tests go much further.
    for (let i = 0; i < 400; i += 1)
      deep = { type: 'bulletList', content: [{ type: 'listItem', content: [deep] }] };
    const huge = { type: 'doc', content: Array.from({ length: 400 }, () => p('x'.repeat(1000))) };
    const { tracker } = make({
      extraIssues: [
        story('CLAIM-900', 'In Dev', { description: null }),
        story('CLAIM-901', 'In Dev', { description: { type: 'doc', content: [deep] } }),
        story('CLAIM-902', 'In Dev', { description: huge }),
        story('CLAIM-903', 'In Dev', { description: { type: 'doc', content: 'no' } }),
      ],
    });
    expect((await tracker.getSlice('CLAIM-900'))?.intentBlocks).toEqual([]);
    for (const key of ['CLAIM-901', 'CLAIM-902', 'CLAIM-903']) {
      const slice = await tracker.getSlice(key);
      expect(slice?.key).toBe(key);
      expect(SliceSchema.safeParse(slice).success).toBe(true);
    }
    const cut = (await tracker.getSlice('CLAIM-902'))?.intentBlocks ?? [];
    expect(cut.length).toBeLessThan(400);
    expect(cut.at(-1)).toMatchObject({ type: 'paragraph', text: expect.stringMatching(/…$/) });
  });
});

describe('blockers', () => {
  const blockedStory = (links: unknown, extra: Record<string, unknown> = {}) =>
    story('CLAIM-900', 'In Dev', { issuelinks: links, ...extra });
  const read = async (issue: JiraIssue, overrides: Record<string, unknown> = {}) => {
    const { jira, tracker } = make({ extraIssues: [issue] }, overrides);
    return { jira, slice: await tracker.getSlice(issue.key) };
  };

  test('an open issue linked as "is blocked by" is a blocker: its key and summary', async () => {
    const { slice } = await read(
      blockedStory([blockedByLink('CLAIM-77', 'Agree the data retention period')]),
    );
    expect(slice?.blockers).toEqual([
      { key: 'CLAIM-77', title: 'Agree the data retention period', url: at('CLAIM-77') },
    ]);
  });

  test('a blocker that is done is no longer in the way', async () => {
    const { slice } = await read(
      blockedStory([
        blockedByLink('CLAIM-77', 'Done already', 'done'),
        blockedByLink('CLAIM-78', 'Not started', 'new'),
        blockedByLink('CLAIM-79', 'Under way', 'indeterminate'),
      ]),
    );
    expect(slice?.blockers.map((b) => b.key)).toEqual(['CLAIM-78', 'CLAIM-79']);
  });

  test('a blocker in another project is shown and never fetched', async () => {
    const { jira, slice } = await read(blockedStory([blockedByLink('PLAT-88', 'Signing certificate')]));
    expect(slice?.blockers).toEqual([{ key: 'PLAT-88', title: 'Signing certificate', url: at('PLAT-88') }]);
    expect(jira.calls).toHaveLength(1);
    expect(jira.calls.some((call) => call.path.includes('PLAT'))).toBe(false);
  });

  test('only the configured link name counts, whatever its letter case or surrounding space', async () => {
    const links = [
      blockedByLink('CLAIM-70', 'Blocks us', 'new', '  Is Blocked BY '),
      blockedByLink('CLAIM-71', 'Only related', 'new', 'relates to'),
      blockedByLink('CLAIM-72', 'Depends', 'new', 'depends on'),
    ];
    expect((await read(blockedStory(links))).slice?.blockers.map((b) => b.key)).toEqual(['CLAIM-70']);
    const renamed = await read(blockedStory(links), { blockedByLinkName: ' Depends On ' });
    expect(renamed.slice?.blockers.map((b) => b.key)).toEqual(['CLAIM-72']);
  });

  test('the issue this one blocks is not a blocker', async () => {
    const outward = {
      type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
      outwardIssue: { key: 'CLAIM-80', fields: { summary: 'Waits for us', status: {} } },
    };
    expect((await read(blockedStory([outward]))).slice?.blockers).toEqual([]);
  });

  test('a flag is a blocker with no ticket, only when the flag field is configured', async () => {
    const flagged = blockedStory([blockedByLink('CLAIM-77', 'A ticket')], {
      [FLAG_FIELD]: [{ value: 'Impediment' }],
    });
    expect((await read(flagged)).slice?.blockers).toEqual([
      { key: 'CLAIM-77', title: 'A ticket', url: at('CLAIM-77') },
    ]);
    expect((await read(flagged, { flaggedField: FLAG_FIELD })).slice?.blockers).toEqual([
      { key: 'CLAIM-77', title: 'A ticket', url: at('CLAIM-77') },
      { key: null, title: 'Flagged in Jira', url: null },
    ]);
  });

  test('an empty flag field is no flag, in any of the shapes Jira might clear it to', async () => {
    for (const empty of [null, undefined, [], '', '  ', false]) {
      const { slice } = await read(blockedStory([], { [FLAG_FIELD]: empty }), { flaggedField: FLAG_FIELD });
      expect(slice?.blockers).toEqual([]);
    }
    for (const set of ['Impediment', { value: 'Impediment' }, [{ value: 'Impediment' }], true]) {
      const { slice } = await read(blockedStory([], { [FLAG_FIELD]: set }), { flaggedField: FLAG_FIELD });
      expect(slice?.blockers).toEqual([{ key: null, title: 'Flagged in Jira', url: null }]);
    }
  });

  test('tasks carry their own blockers, links and flag alike', async () => {
    const task = subtask('CLAIM-950', 'CLAIM-1', 'In Dev');
    task.fields.issuelinks = [blockedByLink('PLAT-9', 'Firewall change')];
    task.fields[FLAG_FIELD] = [{ value: 'Impediment' }];
    const { tracker } = make({ extraIssues: [task] }, { flaggedField: FLAG_FIELD });
    const { tasks } = await tracker.listTasks('CLAIM-1');
    expect(tasks.find((t) => t.key === 'CLAIM-950')?.blockers).toEqual([
      { key: 'PLAT-9', title: 'Firewall change', url: at('PLAT-9') },
      { key: null, title: 'Flagged in Jira', url: null },
    ]);
    expect(tasks.find((t) => t.key === 'CLAIM-11')?.blockers).toEqual([]);
  });

  test('500 blockers are cut to 20, the flag included in the count, and still match the schema', async () => {
    const links = Array.from({ length: 500 }, (_, i) => blockedByLink(`PLAT-${i + 1}`, `Blocker ${i + 1}`));
    const { slice } = await read(blockedStory(links, { [FLAG_FIELD]: ['x'] }), { flaggedField: FLAG_FIELD });
    expect(slice?.blockers).toHaveLength(20);
    expect(slice?.blockers[19]).toEqual({ key: 'PLAT-20', title: 'Blocker 20', url: at('PLAT-20') });
    SliceSchema.parse(slice);
  });

  test('a blocker listed twice is shown once, and a long or hostile title is kept but bounded', async () => {
    const hostile = `<!channel> [x](http://evil.example) ${'😀'.repeat(300)}`;
    const { slice } = await read(
      blockedStory([blockedByLink('CLAIM-77', hostile), blockedByLink('claim-77', 'again')]),
    );
    expect(slice?.blockers).toHaveLength(1);
    const title = slice?.blockers[0]?.title ?? '';
    expect(title.length).toBeLessThanOrEqual(200);
    // Cut between characters, never through one.
    expect(title.isWellFormed()).toBe(true);
    expect(title.startsWith('<!channel>')).toBe(true);
    SliceSchema.parse(slice);
  });

  test('links in a shape that is not understood are passed over, never a crash', async () => {
    const good = blockedByLink('CLAIM-77', 'Real');
    const hostile: unknown[] = [
      null,
      7,
      'is blocked by',
      [],
      {},
      { type: 'is blocked by', inwardIssue: { key: 'CLAIM-1' } },
      { type: { inward: 'is blocked by' } },
      { type: { inward: 'is blocked by' }, inwardIssue: null },
      { type: { inward: 'is blocked by' }, inwardIssue: { key: 42 } },
      { type: { inward: 'is blocked by' }, inwardIssue: { key: 'not a key' } },
      { type: { inward: 'is blocked by' }, inwardIssue: { key: `${'A'.repeat(5000)}-1` } },
      { type: { inward: ['is blocked by'] }, inwardIssue: { key: 'CLAIM-2' } },
      good,
      // No status at all: not evidence that it is done, so it stays, with what title there is.
      { type: { inward: 'is blocked by' }, inwardIssue: { key: 'CLAIM-81' } },
      {
        type: { inward: 'is blocked by' },
        inwardIssue: { key: 'CLAIM-82', fields: { summary: 9, status: 'x' } },
      },
    ];
    const { slice } = await read(blockedStory(hostile));
    expect(slice?.blockers).toEqual([
      { key: 'CLAIM-77', title: 'Real', url: at('CLAIM-77') },
      { key: 'CLAIM-81', title: '', url: at('CLAIM-81') },
      { key: 'CLAIM-82', title: '', url: at('CLAIM-82') },
    ]);
    for (const links of [null, 'x', 7, { length: 3 }, undefined]) {
      expect((await read(blockedStory(links))).slice?.blockers).toEqual([]);
    }
  });

  test('an issue with thousands of links is read only so far', async () => {
    const noise = Array.from({ length: 5000 }, (_, i) =>
      blockedByLink(`PLAT-${i}`, 'x', 'new', 'relates to'),
    );
    const { slice } = await read(blockedStory([...noise, blockedByLink('CLAIM-77', 'Past the bound')]));
    expect(slice?.blockers).toEqual([]);
  });

  test('the link name and the flag field are validated', () => {
    expect(config().blockedByLinkName).toBe('is blocked by');
    expect(config().flaggedField).toBeNull();
    expect(config({ blockedByLinkName: '  waits for ' }).blockedByLinkName).toBe('waits for');
    expect(() => config({ blockedByLinkName: '   ' })).toThrow();
    expect(() => config({ blockedByLinkName: 'x'.repeat(101) })).toThrow();
    expect(() => config({ flaggedField: 'custom field' })).toThrow(/field id/);
    expect(() => config({ flaggedField: '10021' })).toThrow(/field id/);
  });
});

describe('slices with no owning team', () => {
  test("includeUnowned adds the slices with no team to a team's list, and never another team's", async () => {
    const extra = [
      story('CLAIM-901', 'In Dev', { [TEAM_FIELD]: { name: 'night-shift' } }),
      story('CLAIM-902', 'In Dev', { [TEAM_FIELD]: { name: 'sales' } }),
      story('CLAIM-903', 'In Dev'),
    ];
    const { tracker } = make({ extraIssues: extra });
    const strict = (await tracker.listSlices({ owningTeam: 'night-shift' })).slices.map((s) => s.key);
    const wide = (await tracker.listSlices({ owningTeam: 'night-shift', includeUnowned: true })).slices.map(
      (s) => s.key,
    );
    expect(strict).toContain('CLAIM-901');
    expect(strict).not.toContain('CLAIM-903');
    expect(wide).toEqual(expect.arrayContaining(['CLAIM-901', 'CLAIM-903']));
    expect(wide).not.toContain('CLAIM-902');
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

  test('asked to keep the oldest, a cut list leaves out the newest instead, and says which it kept', async () => {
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
    const { slices, problems } = await tracker.listSlices({ owningTeam: 'night-shift', keep: 'oldest' });
    expect(slices.map((s) => s.key)).toEqual(['CLAIM-901', 'CLAIM-902', 'CLAIM-904']);
    expect(problems).toEqual([
      {
        code: 'too_many_slices',
        message:
          'Only the 3 least recently updated slices are shown: Jira has more in flight than the configured limit, and the more recently updated were left out.',
      },
    ]);
    // Under the limit, the question makes no difference.
    const all = make({ extraIssues: mine }, { maxSlices: 50 }).tracker;
    expect(await all.listSlices({ owningTeam: 'night-shift', keep: 'oldest' })).toEqual(
      await all.listSlices({ owningTeam: 'night-shift' }),
    );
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
      expect(String((error as Error).cause)).toContain(
        status === 429 ? 'answered 429' : `Jira answered ${status}`,
      );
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
    expect(issueTypesOf(c)).toEqual({ feature: 'Epic', slice: 'Story', task: 'Sub-task' });
    expect(c.mapping).toBeUndefined();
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

describe('the stage names of the model before Specifying, Planning and Proved', () => {
  test('a status map that says ready-for-release or in-release-testing is read as proved: the wait for a deployment is outside the team clock', () => {
    const mapped = config({
      statusMap: {
        'In Dev': 'in-build',
        'Ready for Release': 'ready-for-release',
        'Release Testing': 'in-release-testing',
        Done: 'released',
      },
    });
    expect(mapped.statusMap).toEqual({
      'In Dev': 'in-build',
      'Ready for Release': 'proved',
      'Release Testing': 'proved',
      Done: 'released',
    });
  });

  test('a slice at a status mapped to ready, in-review or handover is read at planning, in build and in testing; a task keeps its own', async () => {
    const extra = [
      story('CLAIM-960', 'Ready for Dev'),
      story('CLAIM-961', 'Code Review'),
      story('CLAIM-962', 'Handover'),
      subtask('CLAIM-963', 'CLAIM-961', 'Code Review'),
      subtask('CLAIM-964', 'CLAIM-962', 'Handover'),
      subtask('CLAIM-965', 'CLAIM-960', 'Ready for Dev'),
    ];
    const { tracker } = make({ extraIssues: extra });
    const stages = new Map((await tracker.listSlices({})).slices.map((one) => [one.key, one.stage]));
    expect([stages.get('CLAIM-960'), stages.get('CLAIM-961'), stages.get('CLAIM-962')]).toEqual([
      'planning',
      'in-build',
      'in-testing',
    ]);
    const tasks = async (key: string) => (await tracker.listTasks(key)).tasks.map((task) => task.stage);
    expect(await tasks('CLAIM-961')).toEqual(['in-review']);
    expect(await tasks('CLAIM-962')).toEqual(['handover']);
    expect(await tasks('CLAIM-960')).toEqual(['ready']);
  });
});

describe('the deployed stage', () => {
  test('a status may be mapped to it, and a slice and a task there are read like any other', async () => {
    expect(config().statusMap['Deployed']).toBe('deployed');
    const extra = [story('CLAIM-950', 'Deployed'), subtask('CLAIM-951', 'CLAIM-950', 'Deployed')];
    const { tracker } = make({ extraIssues: extra });
    const listed = (await tracker.listSlices({})).slices.find((s) => s.key === 'CLAIM-950');
    expect(listed?.stage).toBe('deployed');
    expect((await tracker.listTasks('CLAIM-950')).tasks.map((t) => t.stage)).toEqual(['deployed']);
  });

  test('a blocked status may be shown there', () => {
    expect(config({ blockedStatuses: ['Blocked'], blockedStage: 'deployed' }).blockedStage).toBe('deployed');
  });
});

describe('recently released slices', () => {
  const DAY = 24 * 3600_000;
  /** The sample's today. QUOTE-1 (CLAIM-301) was released 21 days before it, QUOTE-6 six days before. */
  const NOW = Date.parse('2026-11-23T00:00:00.000Z');
  const RELEASED =
    'project = "CLAIM" AND issuetype = "Story" AND status IN ("Released", "Closed") AND updated >= "-14d"';
  const key = (sample: string) => {
    const index = sampleData().slices.findIndex((s) => s.key === sample);
    const found = seed().slices[index]?.key;
    if (!found) throw new Error(`no ${sample}`);
    return found;
  };
  function at(
    options: Parameters<typeof fakeJira>[1] = {},
    overrides: Record<string, unknown> = {},
    now = NOW,
  ) {
    const jira = fakeJira(seed(), { now: () => now, pageSize: 50, ...options });
    const tracker = new JiraTracker(config(overrides), credentials, { fetch: jira.fetch, now: () => now });
    const jqls = () => jira.calls.map((call) => String(call.body?.jql));
    return { jira, tracker, jqls };
  }
  const releasedKeys = (list: { slices: Array<{ key: string; stage: string }> }) =>
    list.slices.filter((s) => s.stage === 'released').map((s) => s.key);
  const released = (n: number, day: number, extra: Record<string, unknown> = {}) =>
    story(`CLAIM-${n}`, 'Released', {
      updated: `2026-11-${String(day).padStart(2, '0')}T10:00:00.000+1100`,
      ...extra,
    });

  const scanCut = {
    code: 'too_many_released',
    message:
      'Only the 1000 released tickets with the highest issue numbers were looked through: Jira has more that were updated in the last 14 days, and any released slices among the rest are not shown.',
  };

  test('not asked for, nothing more is requested than before', async () => {
    const plain = at();
    await plain.tracker.listSlices({});
    const asked = at();
    await asked.tracker.listSlices({ released: { withinDays: 14 } });
    expect(plain.jqls()).toEqual(asked.jqls().slice(0, -1));
    expect(plain.jqls().some((jql) => jql.includes('status IN'))).toBe(false);
  });

  test('they are read with one more query of their own: released statuses, updated within the days', async () => {
    const { tracker, jira, jqls } = at();
    const list = await tracker.listSlices({ released: { withinDays: 14 } });
    expect(jqls().at(-1)).toBe(`${RELEASED} ORDER BY key DESC`);
    expect(jira.calls.at(-1)?.body.fields).toEqual(jira.calls[0]?.body.fields);
    expect(releasedKeys(list)).toEqual([key('QUOTE-6')]);
    // The sample's closed slice is released work too, and is listed at its own stage.
    expect(list.slices.filter((s) => s.stage === 'closed').map((s) => s.key)).toEqual([key('QUOTE-7')]);
    expect(list.problems).toEqual([]);
    const wider = await at().tracker.listSlices({ released: { withinDays: 90 } });
    expect(releasedKeys(wider)).toEqual([key('QUOTE-1'), key('QUOTE-6')]);
    // Everything in flight is still there, and the whole list is in key order.
    const inFlight = (await at().tracker.listSlices({})).slices.map((s) => s.key);
    expect(list.slices.map((s) => s.key).filter((k) => inFlight.includes(k))).toEqual(inFlight);
    expect(SliceSchema.array().parse(list.slices)).toHaveLength(inFlight.length + 2);
  });

  test('every status mapped to released is asked for, quoted safely', async () => {
    const { tracker, jqls } = at(
      {
        extraIssues: [
          released(960, 20),
          { ...released(961, 20), fields: { ...released(961, 20).fields, status: { name: 'Live "prod"' } } },
        ],
      },
      { statusMap: { ...statusMap, 'Live "prod"': 'released' } },
    );
    const list = await tracker.listSlices({ released: { withinDays: 14 } });
    expect(jqls().at(-1)).toContain('status IN ("Released", "Closed", "Live \\"prod\\"")');
    expect(releasedKeys(list)).toEqual([key('QUOTE-6'), 'CLAIM-960', 'CLAIM-961']);
  });

  test('with no status mapped to released or closed there is nothing to ask for', async () => {
    const { released: _dropped, closed: _too, ...rest } = STAGE_TO_STATUS;
    const map = Object.fromEntries(Object.entries(rest).map(([stage, status]) => [status, stage]));
    const { tracker, jqls } = at({}, { statusMap: map });
    await tracker.listSlices({ released: { withinDays: 14 } });
    expect(jqls().some((jql) => jql.includes('status IN'))).toBe(false);
  });

  test('a window that is no number of days asks for nothing, and a fraction is rounded down', async () => {
    for (const withinDays of [0, -3, Number.NaN, Number.POSITIVE_INFINITY]) {
      const { tracker, jqls } = at();
      expect(releasedKeys(await tracker.listSlices({ released: { withinDays } }))).toEqual([]);
      expect(jqls().some((jql) => jql.includes('status IN'))).toBe(false);
    }
    const { tracker, jqls } = at();
    await tracker.listSlices({ released: { withinDays: 14.9 } });
    expect(jqls().at(-1)).toContain('updated >= "-14d"');
  });

  test('tracker.scope applies to them too, the free clause last', async () => {
    const clause = 'sprint in openSprints()';
    const { tracker, jqls } = at(
      {
        extraIssues: [released(960, 20, { labels: ['pilot'] }), released(961, 20)],
        scopeClauses: { [clause]: () => true },
      },
      { scope: { label: 'pilot', jql: clause } },
    );
    const list = await tracker.listSlices({ released: { withinDays: 14 } });
    expect(jqls().at(-1)).toBe(`${RELEASED} AND labels = "pilot" AND (${clause}) ORDER BY key DESC`);
    expect(releasedKeys(list)).toEqual(['CLAIM-960']);
  });

  test('they are for the team asked for', async () => {
    const extra = [
      released(960, 20, { [TEAM_FIELD]: { name: 'night-shift' } }),
      released(961, 20, { [TEAM_FIELD]: { name: 'sales' } }),
    ];
    const { tracker } = at({ extraIssues: extra });
    const list = await tracker.listSlices({ owningTeam: 'night-shift', released: { withinDays: 14 } });
    expect(list.slices.map((s) => s.key)).toEqual(['CLAIM-960']);
  });

  test('they have a cap of their own, keep the most recently updated, and never use up tracker.maxSlices', async () => {
    const inFlight = (await at().tracker.listSlices({})).slices.length;
    // 104 released on the 20th, and one on the 12th: the oldest inside the window.
    const many = Array.from({ length: 104 }, (_, i) => released(1000 + i, 20));
    const { tracker } = at({ extraIssues: [released(999, 12), ...many] }, { maxSlices: inFlight });
    const list = await tracker.listSlices({ released: { withinDays: 14 } });
    expect(list.slices).toHaveLength(inFlight + 100);
    const kept = releasedKeys(list);
    expect(kept).toHaveLength(100);
    expect(kept).not.toContain('CLAIM-999');
    // Among those updated at the same moment, the lowest keys are kept, so the cut does not wander.
    expect(kept).toContain('CLAIM-1000');
    expect(kept).not.toContain('CLAIM-1103');
    expect(list.problems).toEqual([
      {
        code: 'too_many_released',
        message:
          'Only the 100 most recently updated released slices are shown: Jira has more that were updated in the last 14 days.',
      },
    ]);
  });

  test('a cut list of work in flight and a cut list of released work are said separately', async () => {
    const many = Array.from({ length: 101 }, (_, i) => released(1000 + i, 20));
    const { tracker } = at({ extraIssues: many }, { maxSlices: 3 });
    const list = await tracker.listSlices({ released: { withinDays: 14 } });
    expect(list.slices).toHaveLength(103);
    expect(list.problems.map((p) => p.code)).toEqual(['too_many_slices', 'too_many_released']);
  });

  test('only so many released tickets are looked through, and it says so when that cut the list', async () => {
    const theirs = Array.from({ length: 1000 }, (_, i) =>
      released(2000 + i, 20, { [TEAM_FIELD]: { name: 'sales' } }),
    );
    const mine = released(1500, 20, { [TEAM_FIELD]: { name: 'night-shift' } });
    const { tracker, jira } = at({ extraIssues: [mine, ...theirs], pageSize: 100 });
    const before = jira.calls.length;
    const list = await tracker.listSlices({ owningTeam: 'night-shift', released: { withinDays: 14 } });
    // Ten pages of a hundred, highest numbers first, then one ticket more to learn that there is
    // more. That one is only counted: CLAIM-1500 is not shown on the strength of it.
    const asked = jira.calls.slice(before).filter((c) => String(c.body?.jql).includes('status IN'));
    expect(asked.map((c) => c.body.maxResults)).toEqual([...Array.from({ length: 10 }, () => 100), 1]);
    expect(list.slices).toEqual([]);
    expect(list.problems).toEqual([scanCut]);
  });

  test('exactly as many as are looked through, and none beyond, is not a cut list', async () => {
    const theirs = Array.from({ length: 999 }, (_, i) =>
      released(2000 + i, 20, { [TEAM_FIELD]: { name: 'sales' } }),
    );
    const mine = released(1500, 20, { [TEAM_FIELD]: { name: 'night-shift' } });
    // The sample's own two inside the window (one released, one closed) are among the thousand.
    const { tracker } = at({ extraIssues: [mine, ...theirs.slice(2)], pageSize: 100 });
    const all = await tracker.listSlices({ released: { withinDays: 14 } });
    expect(releasedKeys(all)).toHaveLength(100);
    const list = await at({ extraIssues: [mine, ...theirs.slice(2)], pageSize: 100 }).tracker.listSlices({
      owningTeam: 'night-shift',
      released: { withinDays: 14 },
    });
    expect(list.slices.map((s) => s.key)).toEqual(['CLAIM-1500']);
    expect(list.problems).toEqual([]);
  });

  test('when the cap and the limit on what is looked through both cut the list, both are said', async () => {
    const many = Array.from({ length: 1001 }, (_, i) => released(2000 + i, 20));
    const { tracker } = at({ extraIssues: many, pageSize: 100 });
    const list = await tracker.listSlices({ released: { withinDays: 14 } });
    expect(releasedKeys(list)).toHaveLength(100);
    expect(list.problems).toEqual([
      {
        code: 'too_many_released',
        message:
          'Only the 100 most recently updated released slices are shown: Jira has more that were updated in the last 14 days.',
      },
      scanCut,
    ]);
  });

  describe('when this host and Jira disagree about the time', () => {
    const HOUR = 3600_000;
    const stamp = (ms: number) => new Date(ms).toISOString().replace('Z', '+0000');
    /** Jira's clock stands `jiraAhead` ms ahead of this host's, which says it is NOW. */
    function clocks(jiraAhead: number, extraIssues: ReturnType<typeof released>[]) {
      const jira = fakeJira(seed(), { now: () => NOW + jiraAhead, extraIssues, pageSize: 50 });
      return new JiraTracker(config(), credentials, { fetch: jira.fetch, now: () => NOW });
    }

    test('this host ahead: a ticket Jira counts inside the window is not dropped at its edge', async () => {
      // Three hours outside fourteen days by this clock; three hours inside by Jira's, six behind.
      const edge = released(960, 1, { updated: stamp(NOW - 14 * DAY - 3 * HOUR) });
      const list = await clocks(-6 * HOUR, [edge]).listSlices({ released: { withinDays: 14 } });
      expect(releasedKeys(list)).toEqual([key('QUOTE-6'), 'CLAIM-960']);
    });

    test('this host behind: a ticket updated later than this clock says it is now is still listed', async () => {
      const ahead = released(960, 1, { updated: stamp(NOW + 2 * HOUR) });
      const list = await clocks(6 * HOUR, [ahead]).listSlices({ released: { withinDays: 14 } });
      expect(releasedKeys(list)).toEqual([key('QUOTE-6'), 'CLAIM-960']);
    });

    test('the allowance is one day: a looser answer still cannot list a ticket older than that', async () => {
      const inside = released(960, 1, { updated: stamp(NOW - 15 * DAY + HOUR) });
      const outside = released(961, 1, { updated: stamp(NOW - 15 * DAY - HOUR) });
      // Jira two days behind sends both.
      const list = await clocks(-2 * DAY, [inside, outside]).listSlices({ released: { withinDays: 14 } });
      expect(releasedKeys(list)).toEqual([key('QUOTE-6'), 'CLAIM-960']);
    });
  });

  test('what Jira returns beyond what was asked is left out: too old, not released, another project', async () => {
    // Jira's clock is a year behind here, so its answer holds every released story it has.
    const extra = [released(960, 20), story('OTHER-1', 'Released')];
    const jira = fakeJira(seed(), { now: () => NOW - 365 * DAY, extraIssues: extra, pageSize: 50 });
    const loose: typeof fetch = async (input, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      // The released query, answered as if it had asked for every story in every project.
      if (typeof body?.jql === 'string' && body.jql.includes('status IN')) {
        body.jql = 'issuetype = "Story" ORDER BY key DESC';
        return jira.fetch(input, { ...init, body: JSON.stringify(body) });
      }
      return jira.fetch(input, init);
    };
    const tracker = new JiraTracker(config(), credentials, { fetch: loose, now: () => NOW });
    const list = await tracker.listSlices({ released: { withinDays: 14 } });
    expect(releasedKeys(list)).toEqual([key('QUOTE-6'), 'CLAIM-960']);
    const inFlight = (await at().tracker.listSlices({})).slices.map((s) => s.key);
    expect(list.slices.map((s) => s.key)).toEqual(
      [...inFlight, key('QUOTE-6'), key('QUOTE-7'), 'CLAIM-960'].sort((a, b) =>
        a.localeCompare(b, 'en', { numeric: true }),
      ),
    );
  });

  test('a released story with no time, or one that cannot be read, is not listed as recent', async () => {
    const extra = [released(960, 20, { updated: undefined }), released(961, 20, { updated: 'yesterday' })];
    const jira = fakeJira(seed(), { now: () => 0, extraIssues: extra, pageSize: 50 });
    const tracker = new JiraTracker(config(), credentials, { fetch: jira.fetch, now: () => NOW });
    expect(releasedKeys(await tracker.listSlices({ released: { withinDays: 14 } }))).toEqual([
      key('QUOTE-6'),
    ]);
  });

  describe('when the released query fails and the one for work in flight does not', () => {
    /** Answers the released query with this, and everything else as the fake does. */
    function failingReleased(answer: () => Response | Promise<Response>, overrides = {}, options = {}) {
      const jira = fakeJira(seed(), { now: () => NOW, pageSize: 50, ...options });
      const failing: typeof fetch = async (input, init) =>
        String(init?.body).includes('status IN') ? answer() : jira.fetch(input, init);
      return new JiraTracker(config(overrides), credentials, { fetch: failing, now: () => NOW });
    }
    const json = (status: number, body: unknown = {}) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

    test('the work in flight is listed whole, with a problem that names the released query and the cause', async () => {
      const tracker = failingReleased(() => json(503));
      const inFlight = await tracker.listSlices({});
      const list = await tracker.listSlices({ released: { withinDays: 14 } });
      expect(list.slices).toEqual(inFlight.slices);
      expect(list.problems).toEqual([
        ...inFlight.problems,
        {
          code: 'released_unavailable',
          message:
            'Recently released slices are not shown: the query for released slices failed (Jira answered 503, a fault at the service, not a setting here). Work in flight was read and is shown.',
        },
      ]);
    });

    test('Jira not answering at all is the same', async () => {
      const tracker = failingReleased(() => {
        throw Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' });
      });
      const list = await tracker.listSlices({ owningTeam: 'sales', released: { withinDays: 14 } });
      expect(list.slices.length).toBeGreaterThan(0);
      expect(releasedKeys(list)).toEqual([]);
      expect(list.problems.at(-1)).toMatchObject({
        code: 'released_unavailable',
        message: expect.stringMatching(/the query for released slices failed \(Jira could not be reached/),
      });
    });

    test('a refusal names the released query, never tracker.scope.jql: that clause has just been accepted', async () => {
      const clause = 'sprint in openSprints()';
      const tracker = failingReleased(
        () => json(400, { errorMessages: ['Error in the\n JQL Query.'] }),
        { scope: { jql: clause } },
        { scopeClauses: { [clause]: () => true } },
      );
      const list = await tracker.listSlices({ released: { withinDays: 14 } });
      expect(list.slices).toEqual((await tracker.listSlices({})).slices);
      expect(list.problems).toEqual([
        {
          code: 'released_unavailable',
          message:
            'Recently released slices are not shown: Jira refused the query for released slices (Jira answered 400: Error in the JQL Query.). Work in flight was read and is shown.',
        },
      ]);
      expect(JSON.stringify(list.problems)).not.toContain('tracker.scope');
    });

    test('a refusal that names a status does not send anyone to the status settings either', async () => {
      const tracker = failingReleased(() =>
        json(400, { errorMessages: ["The value 'Released' does not exist for the field 'status'."] }),
      );
      const [problem] = (await tracker.listSlices({ released: { withinDays: 14 } })).problems;
      expect(problem?.code).toBe('released_unavailable');
      expect(problem?.message).not.toMatch(/tracker\.(ignoreStatuses|statusMap)/);
    });

    test('work in flight failing still fails the list', async () => {
      const jira = fakeJira(seed(), { now: () => NOW, pageSize: 50 });
      const tracker = new JiraTracker(config(), credentials, { fetch: jira.fetch, now: () => NOW });
      jira.failNext(503);
      await expect(tracker.listSlices({ released: { withinDays: 14 } })).rejects.toBeInstanceOf(
        PortUnavailableError,
      );
    });
  });
});

test('the automations of the book are never guessed: Jira says nothing of them here, and nothing is asked', async () => {
  const fake = fakeJira(sampleData());
  const tracker = new JiraTracker(
    JiraTrackerConfigSchema.parse({
      kind: 'jira',
      baseUrl: 'https://example.atlassian.net',
      projectKey: 'CLAIM',
      auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
      statusMap: { 'In Dev': 'in-build' },
    }),
    { email: 'bot@example.com', token: 'MARKER-token' },
    { fetch: fake.fetch },
  );
  const found = await tracker.automations();
  expect(Object.keys(found).sort()).toEqual([
    'close-on-release',
    'flag-defect-without-team',
    'record-resolved',
  ]);
  for (const one of Object.values(found)) {
    expect(one.state).toBe('unreadable');
    expect(one.state === 'unreadable' ? one.reason : '').toMatch(/api\.atlassian\.com/);
  }
  expect(fake.calls).toEqual([]);
});
