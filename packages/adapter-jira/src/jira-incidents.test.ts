import { IncidentSchema } from '@rangefinder-dev/core';
import { describe, expect, test } from 'vitest';
import { textToAdf } from './adf.js';
import { JiraTrackerConfigSchema } from './config.js';
import { JiraTracker } from './jira-tracker.js';
import { JiraTrackerWriter } from './jira-tracker-writer.js';
import {
  FAKE_ACCOUNT,
  fakeJira,
  type JiraIssue,
  STAGE_TO_STATUS,
  TEAM_FIELD,
} from './test-support/fake-jira.js';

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
    // Open and lately closed are searched apart, for each way of recognising one: an old closed
    // incident is never read, so it can crowd nothing out.
    expect([...new Set(searches().map((call) => (call.body as { jql: string }).jql))]).toEqual([
      'project = "CLAIM" AND issuetype = "Incident" AND statusCategory != Done ORDER BY updated DESC, key ASC',
      'project = "CLAIM" AND labels = "incident" AND statusCategory != Done ORDER BY updated DESC, key ASC',
      'project = "CLAIM" AND issuetype = "Incident" AND statusCategory = Done AND statusCategoryChangedDate >= "-30d" ORDER BY updated DESC, key ASC',
      'project = "CLAIM" AND labels = "incident" AND statusCategory = Done AND statusCategoryChangedDate >= "-30d" ORDER BY updated DESC, key ASC',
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
      'project = "CLAIM" AND issuetype = "Incident" AND statusCategory != Done AND labels = "claims-scope" ORDER BY updated DESC, key ASC',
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
      'Only the 200 most recently updated open incidents were read: there are more, and they are not shown or counted.',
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

const done = { name: STAGE_TO_STATUS.closed, statusCategory: { key: 'done' } };

describe('open incidents are never crowded out by closed ones', () => {
  test('201 incidents closed long ago and updated lately, and one open and untouched for a year: the open one is read, and none of the old ones is', async () => {
    const old = Array.from({ length: 201 }, (_, n) =>
      issue(`CLAIM-${2000 + n}`, 'Incident', 'closed', {
        status: done,
        resolutiondate: '2026-06-01T08:00:00.000+0000',
        statuscategorychangedate: '2026-06-01T08:00:00.000+0000',
        updated: '2026-11-28T10:00:00.000+0000',
      }),
    );
    const { tracker } = over(
      [...old, issue('CLAIM-1', 'Incident', 'in-build', { updated: '2025-11-01T10:00:00.000+0000' })],
      { incidents: { issueType: 'Incident' } },
    );
    const list = await tracker.listIncidents?.({});
    expect(list?.incidents.map((one) => [one.key, one.open])).toEqual([['CLAIM-1', true]]);
    expect(list?.problems).toEqual([]);
  });

  test('each search is bounded and says its own cut: more than 200 closed in the last 30 days costs no open one its place', async () => {
    const lately = Array.from({ length: 203 }, (_, n) =>
      issue(`CLAIM-${3000 + n}`, 'Incident', 'closed', {
        status: done,
        resolutiondate: '2026-11-20T08:00:00.000+0000',
        statuscategorychangedate: '2026-11-20T08:00:00.000+0000',
      }),
    );
    const { tracker } = over([...lately, issue('CLAIM-1', 'Incident', 'in-build')], {
      incidents: { issueType: 'Incident' },
    });
    const list = await tracker.listIncidents?.({});
    expect(list?.incidents.filter((one) => one.open).map((one) => one.key)).toEqual(['CLAIM-1']);
    expect(list?.incidents.filter((one) => !one.open)).toHaveLength(200);
    expect(list?.incidents.find((one) => !one.open)?.closedAt).toBe('2026-11-20T08:00:00.000Z');
    expect(list?.problems.map((problem) => problem.message)).toEqual([
      'Only the 200 most recently updated incidents closed in the last 30 days were read: there are more, and they are not shown or counted.',
    ]);
  });
});

describe('an item recognised as an incident or a toil item is that and nothing else', () => {
  const both = { incidents: { label: 'incident' }, toil: { label: 'toil' }, defects: {} };
  const world = () =>
    over(
      [
        issue('CLAIM-10', 'Story', 'in-build', { labels: ['incident'] }),
        issue('CLAIM-11', 'Story', 'in-build'),
        issue('CLAIM-12', 'Bug', 'in-build', { labels: ['Incident'], priority: { name: 'High' } }),
        issue('CLAIM-13', 'Bug', 'in-build', { priority: { name: 'High' } }),
        issue('CLAIM-14', 'Story', 'ready', { labels: ['toil'] }),
        // Both labels: an incident comes first in the order, so it is not a toil item as well.
        issue('CLAIM-15', 'Bug', 'ready', { labels: ['toil', 'incident'], priority: { name: 'Low' } }),
      ],
      both,
    );

  test('it is left out of the slices and the defects, by list and by key, and out of the history the throughput is counted from', async () => {
    const { tracker } = world();
    expect((await tracker.listSlices({})).slices.map((slice) => slice.key)).toEqual(['CLAIM-11']);
    expect(await tracker.getSlice('CLAIM-10')).toBeNull();
    expect(await tracker.getSlice('CLAIM-14')).toBeNull();
    expect((await tracker.getSlice('CLAIM-11'))?.key).toBe('CLAIM-11');
    const defects = await tracker.listDefects({});
    expect(defects.defects.map((defect) => defect.key)).toEqual(['CLAIM-13']);
    expect(defects.tally?.byStage.reduce((sum, at) => sum + at.count, 0)).toBe(1);
    const history = await tracker.stageHistory({}, { since: new Date(NOW - 90 * 24 * 3600_000) });
    expect(history.items.map((item) => item.key).sort()).toEqual(['CLAIM-11', 'CLAIM-13']);
  });

  test('it is listed as what it is, once: an incident before a toil item', async () => {
    const { tracker } = world();
    expect((await tracker.listIncidents?.({}))?.incidents.map((one) => one.key)).toEqual([
      'CLAIM-10',
      'CLAIM-12',
      'CLAIM-15',
    ]);
    expect((await tracker.listToil?.({}))?.items.map((one) => one.key)).toEqual(['CLAIM-14']);
  });

  test.each([
    [{ incidents: { issueType: 'Bug' }, defects: {} }, /also tracker\.defects\.issueType/],
    [{ toil: { issueType: 'bug' }, defects: {} }, /also tracker\.defects\.issueType/],
    [
      { incidents: { issueType: 'Spike' }, workKinds: { spike: { issueType: 'spike' } } },
      /also tracker\.workKinds\.spike\.issueType/,
    ],
    [
      { toil: { issueType: 'Chore' }, workKinds: { enabling: { issueType: 'Chore' } } },
      /also tracker\.workKinds\.enabling\.issueType/,
    ],
  ])('two kinds that overlap by issue type are refused at load: %j', (kinds, message) => {
    expect(() => config(kinds)).toThrow(message);
  });
});

test('where the scope is by sprints, incidents and toil items are not limited to the sprint, and the reading says so; the board is never asked for them', async () => {
  const { tracker, jira } = over([issue('CLAIM-900', 'Incident', 'in-build')], {
    incidents: { issueType: 'Incident' },
    toil: { label: 'toil' },
    scope: { sprints: { board: 12 } },
  });
  const SAID =
    'Incidents and toil items are not limited to the sprints of the scope (tracker.scope.sprints): an incident is in no sprint’s plan, so every one in the project is read.';
  const list = await tracker.listIncidents?.({});
  expect(list?.incidents.map((one) => one.key)).toEqual(['CLAIM-900']);
  expect(list?.problems.map((problem) => [problem.code, problem.message])).toEqual([['sprint_scope', SAID]]);
  expect((await tracker.listToil?.({}))?.problems.map((problem) => problem.message)).toEqual([SAID]);
  expect(jira.calls.some((call) => call.path.includes('/agile/'))).toBe(false);
});

test('a story labelled as an incident or a toil item is not a slice to the one small read made for the gates, and that read is still one request', async () => {
  const { jira, tracker } = over(
    [
      issue('CLAIM-950', 'Story', 'ready', { labels: ['Incident'] }),
      issue('CLAIM-951', 'Story', 'ready', { labels: ['toil'] }),
      issue('CLAIM-952', 'Story', 'ready'),
    ],
    { incidents: { label: 'incident' }, toil: { label: 'toil' } },
  );
  expect(await tracker.isSlice('CLAIM-950')).toBe(false);
  expect(await tracker.isSlice('CLAIM-951')).toBe(false);
  const before = jira.calls.length;
  expect(await tracker.isSlice('CLAIM-952')).toBe(true);
  expect(jira.calls.length - before).toBe(1);
});

describe('one incident or toil item, and the note on it', () => {
  const KINDS = { incidents: { issueType: 'Incident' }, toil: { label: 'toil' } };
  const issues = () => [
    issue('CLAIM-900', 'Incident', 'closed', {
      created: '2026-11-10T07:00:00.000+0000',
      resolutiondate: '2026-11-12T08:00:00.000+0000',
      [TEAM_FIELD]: { name: 'claims' },
    }),
    issue('CLAIM-910', 'Task', 'ready', { labels: ['toil'] }),
    issue('CLAIM-920', 'Story', 'ready'),
  ];
  const actor = { id: 'u1', name: 'Ana Lima', email: 'ana@example.com' };

  test('an incident is read by its key in one request, with when it was opened and closed, however long ago it closed; anything else is not one', async () => {
    const { jira, tracker } = over(issues(), KINDS);
    const before = jira.calls.length;
    const one = await tracker.getIncident?.('CLAIM-900');
    expect(jira.calls.length - before).toBe(1);
    expect(IncidentSchema.parse(one)).toMatchObject({
      key: 'CLAIM-900',
      open: false,
      stage: 'closed',
      openedAt: '2026-11-10T07:00:00.000Z',
      closedAt: '2026-11-12T08:00:00.000Z',
      owningTeam: 'claims',
      url: 'https://example.atlassian.net/browse/CLAIM-900',
    });
    expect(await tracker.getIncident?.('CLAIM-910')).toBeNull();
    expect(await tracker.getIncident?.('CLAIM-920')).toBeNull();
    expect(await tracker.getIncident?.('CLAIM-999')).toBeNull();
    expect(await tracker.getIncident?.('OTHER-1')).toBeNull();
    expect((await tracker.getToilItem?.('CLAIM-910'))?.key).toBe('CLAIM-910');
    expect(await tracker.getToilItem?.('CLAIM-900')).toBeNull();
    // Listed, an incident says when it was opened too.
    expect((await tracker.listIncidents?.({}))?.incidents[0]?.openedAt).toBe('2026-11-10T07:00:00.000Z');
    const none = over(issues(), {});
    expect(none.tracker.getIncident).toBeUndefined();
    expect(none.tracker.getToilItem).toBeUndefined();
  });

  test('a note is written on an incident or a toil item only, read back as ours in one listing of its comments, and a comment by another account is never ours', async () => {
    const { jira, tracker } = over(issues(), { ...KINDS, writes: { enabled: true } });
    const writer = new JiraTrackerWriter(config({ ...KINDS, writes: { enabled: true } }), credentials, {
      fetch: jira.fetch,
    });
    const note = { marker: 'incident-left-behind', text: 'What it left.\n{"v":1}', actor };
    expect(await writer.upsertItemNote('CLAIM-920', note)).toBeNull();
    expect(await writer.upsertItemNote('CLAIM-999', note)).toBeNull();
    expect(jira.comments('CLAIM-920')).toHaveLength(0);
    expect(await writer.upsertItemNote('CLAIM-900', note)).toMatchObject({ created: true });
    expect(
      await writer.upsertItemNote('CLAIM-900', { ...note, text: 'Again.\n{"v":1,"n":2}' }),
    ).toMatchObject({
      created: false,
    });
    expect(jira.comments('CLAIM-900')).toHaveLength(1);
    expect(await writer.upsertItemNote('CLAIM-910', { ...note, marker: 'toil-occurrences' })).toMatchObject({
      created: true,
    });
    await tracker.getItemNote?.('CLAIM-900', 'incident-left-behind');
    const before = jira.calls.length;
    const read = await tracker.getItemNote?.('CLAIM-900', 'incident-left-behind');
    expect(jira.calls.length - before).toBe(1);
    expect(read).toEqual({ text: 'Again.\n{"v":1,"n":2}', by: 'Ana Lima' });
    expect(await tracker.getItemNote?.('CLAIM-900', 'toil-occurrences')).toBeNull();
    // A forged note: the same words and marker, by somebody else.
    const forged = over(issues(), KINDS);
    forged.jira.addComment(
      'CLAIM-900',
      textToAdf(
        'Forged.\n{"v":1}\n\nRecorded by Rangefinder on behalf of Mallory.\nrangefinder:incident-left-behind',
      ),
      'someone-else',
    );
    expect(await forged.tracker.getItemNote?.('CLAIM-900', 'incident-left-behind')).toBeNull();
    forged.jira.addComment(
      'CLAIM-900',
      textToAdf(
        'Ours.\n{"v":1}\n\nRecorded by Rangefinder on behalf of Ana Lima.\nrangefinder:incident-left-behind',
      ),
      FAKE_ACCOUNT,
    );
    expect((await forged.tracker.getItemNote?.('CLAIM-900', 'incident-left-behind'))?.text).toBe(
      'Ours.\n{"v":1}',
    );
  });
});
