import { IncidentSchema } from '@rangefinder-dev/core';
import { describe, expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
import { JiraTracker } from './jira-tracker.js';
import { fakeJira, type JiraIssue, STAGE_TO_STATUS, TEAM_FIELD } from './test-support/fake-jira.js';

// Recognising incidents and toil items (`tracker.incidents`, `tracker.toil`): by an issue type or
// a label, in the configured scope. They are not slices.

const statusMap = Object.fromEntries(
  Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage]),
);
const NOW = Date.parse('2026-11-29T00:00:00.000Z');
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

const issue = (
  key: string,
  type: string,
  stage: keyof typeof STAGE_TO_STATUS,
  extra: Record<string, unknown> = {},
): JiraIssue => ({
  key,
  fields: {
    summary: `Ticket ${key}`,
    issuetype: { name: type, subtask: false },
    status: { name: STAGE_TO_STATUS[stage] },
    updated: '2026-11-28T10:00:00.000+0000',
    labels: [],
    ...extra,
  },
});
function over(issues: JiraIssue[], overrides: Record<string, unknown>) {
  const jira = fakeJira({ features: [], slices: [], tasks: [] }, { extraIssues: issues, now: () => NOW });
  const tracker = new JiraTracker(config(overrides), credentials, { fetch: jira.fetch, now: () => NOW });
  const searches = () => jira.calls.filter((call) => call.path === '/rest/api/3/search/jql');
  return { jira, tracker, searches };
}

describe('tracker.incidents and tracker.toil in the config file', () => {
  test('each names an issue type or a label; left out, nothing is recognised and the tracker has no such reading', () => {
    expect(config().incidents).toBeUndefined();
    expect(config().toil).toBeUndefined();
    expect(config({ incidents: { issueType: 'Incident' }, toil: { label: 'toil' } })).toMatchObject({
      incidents: { issueType: 'Incident' },
      toil: { label: 'toil' },
    });
    const none = over([], {});
    expect(none.tracker.listIncidents).toBeUndefined();
    expect(none.tracker.listToil).toBeUndefined();
  });

  test.each([
    [{ incidents: {} }, /an issue type or a label/],
    [{ incidents: { issueType: 'Story' } }, /also tracker\.issueTypes\.slice/],
    [{ toil: { issueType: 'Sub-task' } }, /also tracker\.issueTypes\.task/],
    [{ incidents: { issueType: 'Incident' }, toil: { issueType: 'incident' } }, /cannot be both/],
    [{ incidents: { label: 'ops' }, toil: { label: 'OPS' } }, /cannot be both/],
  ])('refuses %j', (kinds, message) => {
    expect(() => config(kinds)).toThrow(message);
  });
});

describe('reading incidents', () => {
  test('open incidents and those closed in the last 30 days, with their stage and when they closed: one bounded search for each way of recognising one', async () => {
    const { tracker, searches } = over(
      [
        issue('CLAIM-900', 'Incident', 'in-build', { [TEAM_FIELD]: { name: 'claims' } }),
        issue('CLAIM-901', 'Incident', 'closed', { resolutiondate: '2026-11-20T08:00:00.000+0000' }),
        // Closed longer ago than 30 days: not read as one to show.
        issue('CLAIM-902', 'Incident', 'closed', {
          resolutiondate: '2026-09-01T08:00:00.000+0000',
          updated: '2026-09-01T08:00:00.000+0000',
        }),
        // Recognised by its label, whatever its type.
        issue('CLAIM-903', 'Bug', 'ready', { labels: ['Incident'] }),
        // Neither the type nor the label.
        issue('CLAIM-904', 'Bug', 'ready'),
        issue('CLAIM-905', 'Story', 'in-build'),
      ],
      { incidents: { issueType: 'Incident', label: 'incident' } },
    );
    const list = await tracker.listIncidents?.({});
    expect(list?.incidents.map((one) => [one.key, one.open, one.stage, one.closedAt])).toEqual([
      ['CLAIM-900', true, 'in-build', null],
      ['CLAIM-901', false, 'closed', '2026-11-20T08:00:00.000Z'],
      ['CLAIM-903', true, 'ready', null],
    ]);
    expect(list?.incidents[0]?.owningTeam).toBe('claims');
    // The one closed more than 30 days ago is counted, not listed.
    expect(list?.notRead).toBe(1);
    for (const one of list?.incidents ?? []) IncidentSchema.parse(one);
    // One search for the type and one for the label, each the most recently updated first.
    // (The stand-in pages by two: a search is as many requests as it has pages.)
    expect([...new Set(searches().map((call) => (call.body as { jql: string }).jql))]).toEqual([
      'project = "CLAIM" AND issuetype = "Incident" ORDER BY updated DESC, key ASC',
      'project = "CLAIM" AND labels = "incident" ORDER BY updated DESC, key ASC',
    ]);
    // For one team: that team's, and those with no team.
    const sales = await tracker.listIncidents?.({ owningTeam: 'sales' });
    expect(sales?.incidents.map((one) => one.key)).toEqual(['CLAIM-901', 'CLAIM-903']);
  });

  test('in the configured scope: the scope’s label and clause narrow the search', async () => {
    const { tracker, searches } = over(
      [issue('CLAIM-900', 'Incident', 'in-build', { labels: ['claims-scope'] })],
      {
        incidents: { issueType: 'Incident' },
        scope: { label: 'claims-scope' },
      },
    );
    expect((await tracker.listIncidents?.({}))?.incidents.map((one) => one.key)).toEqual(['CLAIM-900']);
    expect((searches()[0]?.body as { jql: string } | undefined)?.jql).toBe(
      'project = "CLAIM" AND issuetype = "Incident" AND labels = "claims-scope" ORDER BY updated DESC, key ASC',
    );
  });

  test('at most 200 are read, the most recently updated first: more, and it says how it was cut', async () => {
    const many = Array.from({ length: 205 }, (_, n) =>
      issue(`CLAIM-${1000 + n}`, 'Incident', 'in-build', {
        updated: new Date(NOW - n * 60_000).toISOString().replace('Z', '+0000'),
      }),
    );
    const { tracker } = over(many, { incidents: { issueType: 'Incident' } });
    const list = await tracker.listIncidents?.({});
    expect(list?.incidents).toHaveLength(200);
    expect(list?.problems.map((problem) => problem.message)).toEqual([
      'Only the 200 most recently updated incidents were read: there are more, and they are not shown or counted.',
    ]);
  });

  test('a toil item is read the same way, open ones only', async () => {
    const { tracker } = over(
      [
        issue('CLAIM-950', 'Task', 'ready', { labels: ['toil'] }),
        issue('CLAIM-951', 'Task', 'closed', { labels: ['toil'] }),
      ],
      { toil: { label: 'toil' } },
    );
    const list = await tracker.listToil?.({});
    expect(list?.items.map((one) => one.key)).toEqual(['CLAIM-950']);
  });
});
