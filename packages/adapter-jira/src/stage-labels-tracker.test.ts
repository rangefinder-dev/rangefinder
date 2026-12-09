import { describe, expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
import { JiraTracker } from './jira-tracker.js';
import { fakeJira, type JiraIssue, RANK_FIELD, TEAM_FIELD } from './test-support/fake-jira.js';

const NOW = Date.parse('2026-11-23T00:00:00.000Z');
const statusMap = {
  Backlog: 'backlog',
  'Ready for Dev': 'ready',
  'In Dev': 'in-build',
  Released: 'released',
};
const stageLabels = {
  proposed: 'rf-proposed',
  'being-sliced': 'rf-shaping',
  committed: 'rf-committed',
  closed: 'rf-closed',
};
const config = (overrides: Record<string, unknown> = {}) =>
  JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap,
    owningTeamField: TEAM_FIELD,
    rankField: RANK_FIELD,
    ...overrides,
  });
const story = (key: string, summary: string, status: string, labels: string[] = []): JiraIssue => ({
  key,
  fields: {
    summary,
    issuetype: { name: 'Story' },
    status: { name: status },
    updated: '2026-11-20T10:00:00.000+1100',
    labels,
    description: null,
    [RANK_FIELD]: `0|r${key.replace(/\D/g, '').padStart(5, '0')}:`,
  },
});
const subtask = (key: string, parent: string, status: string, labels: string[] = []): JiraIssue => ({
  key,
  fields: {
    summary: `Task ${key}`,
    issuetype: { name: 'Sub-task' },
    status: { name: status },
    parent: { key: parent },
    labels,
  },
});
function make(issues: JiraIssue[], overrides: Record<string, unknown> = {}) {
  const jira = fakeJira(
    { features: [], slices: [], tasks: [] },
    { extraIssues: issues, pageSize: 50, now: () => NOW },
  );
  const tracker = new JiraTracker(
    config(overrides),
    { email: 'bot@example.com', token: 'tok' },
    {
      fetch: jira.fetch,
      now: () => NOW,
    },
  );
  const searches = () =>
    jira.calls
      .filter((call) => call.path === '/rest/api/3/search/jql')
      .map((call) => ({ jql: String(call.body?.jql), fields: call.body?.fields as string[] }));
  return { jira, tracker, searches };
}
const stages = (list: { slices: Array<{ key: string; stage: string }> }) =>
  Object.fromEntries(list.slices.map((slice) => [slice.key, slice.stage]));

const ISSUES = [
  story('CLAIM-1', 'Plain backlog', 'Backlog'),
  story('CLAIM-2', 'Asked for', 'Backlog', ['rf-proposed']),
  story('CLAIM-3', 'Under way', 'Backlog', ['rf-shaping', 'rf-proposed']),
  story('CLAIM-4', 'Promised', 'Backlog', ['other', 'RF-Committed']),
  story('CLAIM-5', 'Ready all the same', 'Ready for Dev', ['rf-proposed', 'rf-committed', 'rf-closed']),
  story('CLAIM-6', 'In build all the same', 'In Dev', ['rf-committed', 'rf-closed']),
  story('CLAIM-7', 'Out', 'Released'),
  story('CLAIM-8', 'Out and reviewed', 'Released', ['rf-closed']),
  story('CLAIM-9', 'Not closed by a label alone', 'Backlog', ['rf-closed']),
];

describe('statuses for the upstream stages', () => {
  test('a status may be mapped to each new stage, and is read like any other', async () => {
    const map = {
      ...statusMap,
      Proposed: 'proposed',
      'Being Sliced': 'being-sliced',
      Committed: 'committed',
      Closed: 'closed',
    };
    const { tracker, searches } = make(
      [
        story('CLAIM-1', 'A', 'Proposed'),
        story('CLAIM-2', 'B', 'Being Sliced'),
        story('CLAIM-3', 'C', 'Committed'),
        story('CLAIM-4', 'D', 'Closed'),
        story('CLAIM-5', 'E', 'Released'),
      ],
      { statusMap: map },
    );
    expect(stages(await tracker.listSlices({}))).toEqual({
      'CLAIM-1': 'proposed',
      'CLAIM-2': 'being-sliced',
      'CLAIM-3': 'committed',
    });
    // Closed work is left out of the work in flight by Jira itself, as released work is.
    expect(searches()[0]?.jql).toContain('status NOT IN ("Released", "Closed")');
    expect((await tracker.getSlice('CLAIM-4'))?.stage).toBe('closed');
    const withReleased = await tracker.listSlices({ released: { withinDays: 14 } });
    expect(searches().at(-1)?.jql).toContain('status IN ("Released", "Closed") AND updated >= "-14d"');
    expect(stages(withReleased)).toMatchObject({ 'CLAIM-4': 'closed', 'CLAIM-5': 'released' });
  });
});

describe('labels as a fallback', () => {
  test('a label refines a slice that has not started, and released to closed; nothing else', async () => {
    const { tracker } = make(ISSUES, { stageLabels });
    const list = await tracker.listSlices({ released: { withinDays: 14 } });
    expect(stages(list)).toEqual({
      'CLAIM-1': 'backlog',
      'CLAIM-2': 'proposed',
      'CLAIM-3': 'being-sliced',
      'CLAIM-4': 'committed',
      'CLAIM-5': 'planning',
      'CLAIM-6': 'in-build',
      'CLAIM-7': 'released',
      'CLAIM-8': 'closed',
      'CLAIM-9': 'backlog',
    });
    expect(list.problems).toEqual([]);
    expect((await tracker.getSlice('CLAIM-4'))?.stage).toBe('committed');
    expect((await tracker.getSlice('CLAIM-8'))?.stage).toBe('closed');
  });

  test('without the setting the same labels say nothing', async () => {
    const { tracker } = make(ISSUES);
    const list = await tracker.listSlices({ released: { withinDays: 14 } });
    expect(new Set(Object.values(stages(list)))).toEqual(
      new Set(['backlog', 'planning', 'in-build', 'released']),
    );
  });

  test('a status mapped to an upstream stage and a label: the furthest along wins, never backwards', async () => {
    const map = { ...statusMap, Proposed: 'proposed', Committed: 'committed' };
    const { tracker } = make(
      [
        story('CLAIM-1', 'A', 'Proposed', ['rf-committed']),
        story('CLAIM-2', 'B', 'Committed', ['rf-proposed']),
        story('CLAIM-3', 'C', 'Proposed', ['rf-shaping']),
      ],
      { statusMap: map, stageLabels },
    );
    expect(stages(await tracker.listSlices({}))).toEqual({
      'CLAIM-1': 'committed',
      'CLAIM-2': 'committed',
      'CLAIM-3': 'being-sliced',
    });
  });

  test('a task is never refined by a label', async () => {
    const { tracker } = make(
      [
        story('CLAIM-1', 'A', 'Backlog', ['rf-committed']),
        subtask('CLAIM-11', 'CLAIM-1', 'Backlog', ['rf-committed']),
        subtask('CLAIM-12', 'CLAIM-1', 'Released', ['rf-closed']),
      ],
      { stageLabels },
    );
    const { tasks } = await tracker.listTasks('CLAIM-1');
    expect(tasks.map((task) => [task.key, task.stage])).toEqual([
      ['CLAIM-11', 'backlog'],
      ['CLAIM-12', 'released'],
    ]);
  });

  test('a closed slice is not work in flight, and a team sees its own', async () => {
    const mine = { [TEAM_FIELD]: 'Claims' };
    const closed = story('CLAIM-8', 'Out and reviewed', 'Released', ['rf-closed']);
    closed.fields = { ...closed.fields, ...mine };
    const { tracker } = make([closed, story('CLAIM-9', 'Other', 'Released', ['rf-closed'])], { stageLabels });
    expect((await tracker.listSlices({})).slices).toEqual([]);
    const list = await tracker.listSlices({ owningTeam: 'Claims', released: { withinDays: 14 } });
    expect(stages(list)).toEqual({ 'CLAIM-8': 'closed' });
  });

  test('the setting changes no query, no order and no field list when every story is a slice', async () => {
    const run = async (overrides: Record<string, unknown>) => {
      const { tracker, searches } = make(ISSUES, overrides);
      await tracker.listSlices({ released: { withinDays: 14 } });
      await tracker.listTasks('CLAIM-1');
      await tracker.listTeams();
      return searches();
    };
    const without = await run({});
    const withLabels = await run({ stageLabels });
    expect(withLabels).toEqual(without);
    expect(without[0]?.fields).toEqual([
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
    // A label name is compared here, never sent: it is in no query.
    expect(withLabels.some(({ jql }) => /rf-/.test(jql))).toBe(false);
  });
});

describe('labels with platform stories', () => {
  const platformStories = { platforms: { ios: { prefixes: ['[iOS]'] }, android: { prefixes: ['[And]'] } } };
  const GROUPS = [
    story('CLAIM-1', '[iOS] Pay by card', 'Backlog', ['rf-committed']),
    story('CLAIM-2', '[And] Pay by card', 'Backlog', ['rf-shaping']),
    story('CLAIM-3', '[iOS] Refunds', 'Released', ['rf-closed']),
    story('CLAIM-4', '[And] Refunds', 'Released', ['rf-closed']),
    story('CLAIM-5', '[iOS] Receipts', 'Released', ['rf-closed']),
    story('CLAIM-6', '[And] Receipts', 'Released'),
    story('CLAIM-7', 'No platform', 'Backlog', ['rf-proposed']),
  ];

  test('each story is refined before the group is made: the slice stands at the least advanced', async () => {
    const { tracker } = make(GROUPS, { platformStories, stageLabels });
    const list = await tracker.listSlices({ released: { withinDays: 14 } });
    expect(stages(list)).toEqual({
      'CLAIM-1': 'being-sliced',
      'CLAIM-3': 'closed',
      'CLAIM-5': 'released',
      'CLAIM-7': 'proposed',
    });
    // Neither released group is work in flight.
    expect(Object.keys(stages(await tracker.listSlices({})))).toEqual(['CLAIM-1', 'CLAIM-7']);
    const { tasks } = await tracker.listTasks('CLAIM-1');
    expect(tasks.map((task) => [task.key, task.stage])).toEqual([
      ['CLAIM-1', 'committed'],
      ['CLAIM-2', 'being-sliced'],
    ]);
    expect((await tracker.getSlice('CLAIM-3'))?.stage).toBe('closed');
  });

  test('the reading of the stories asks for labels only when the setting is present, and nothing else changes', async () => {
    const run = async (overrides: Record<string, unknown>) => {
      const { tracker, searches } = make(GROUPS, { platformStories, ...overrides });
      await tracker.listSlices({ released: { withinDays: 14 } });
      return searches();
    };
    const without = await run({});
    const withLabels = await run({ stageLabels });
    const scan = ['summary', 'status', 'issuetype', 'parent', 'updated', 'created', TEAM_FIELD, RANK_FIELD];
    expect(without[0]?.fields).toEqual(scan);
    expect(withLabels[0]?.fields).toEqual([...scan, 'labels']);
    expect(withLabels[0]?.jql).toBe(without[0]?.jql);
    expect(withLabels[0]?.jql).toBe('project = "CLAIM" AND issuetype = "Story" ORDER BY key DESC');
    expect(withLabels.some(({ jql }) => /rf-/.test(jql))).toBe(false);
    // The words of the stories shown are read by key, as before, with the same fields.
    expect(withLabels).toHaveLength(without.length);
    expect(withLabels.slice(1).map(({ fields }) => fields)).toEqual(
      without.slice(1).map(({ fields }) => fields),
    );
  });
});
