import { MAX_HISTORY_WEEKS, StageHistorySchema } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
import { HISTORY_KEPT_MS, MAX_HISTORY_ISSUES_PER_SEARCH } from './jira-history.js';
import { JiraTracker } from './jira-tracker.js';
import {
  type FakeChange,
  fakeJira,
  type JiraIssue,
  STAGE_TO_STATUS,
  statusId,
  TEAM_FIELD,
} from './test-support/fake-jira.js';

const statusMap = Object.fromEntries(
  Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage]),
);
const base = {
  kind: 'jira',
  baseUrl: 'https://example.atlassian.net',
  projectKey: 'CLAIM',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap,
  owningTeamField: TEAM_FIELD,
};
const credentials = { email: 'bot@example.com', token: 'tok-secret' };
const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;
/** A Wednesday. */
const NOW = Date.parse('2026-11-25T09:00:00.000Z');
const since = new Date(Date.parse('2026-11-23T00:00:00.000Z') - 12 * WEEK);
const ago = (days: number): number => NOW - days * DAY;
const jiraTime = (ms: number): string => new Date(ms).toISOString().replace('Z', '+0000');

const issue = (
  key: string,
  status: string,
  extra: Record<string, unknown> = {},
  type = 'Story',
): JiraIssue => ({
  key,
  fields: {
    summary: `Summary of ${key}`,
    issuetype: { name: type, subtask: false },
    status: { name: status },
    created: jiraTime(ago(30)),
    updated: jiraTime(ago(1)),
    labels: [],
    [TEAM_FIELD]: { id: 't', name: 'claims' },
    ...extra,
  },
});
const moved = (at: number, from: string, to: string): FakeChange => ({
  created: at,
  author: { displayName: 'Priya Nair', accountId: 'acc-1' },
  items: [{ field: 'status', fieldId: 'status', fromString: from, toString: to }],
});

function over(
  issues: JiraIssue[],
  changelogs: Record<string, FakeChange[]> = {},
  overrides: Record<string, unknown> = {},
  options: Parameters<typeof fakeJira>[1] = {},
) {
  let now = NOW;
  const jira = fakeJira(
    { features: [], slices: [], tasks: [] },
    { extraIssues: issues, pageSize: 100, changelogs, now: () => now, ...options },
  );
  const tracker = new JiraTracker(JiraTrackerConfigSchema.parse({ ...base, ...overrides }), credentials, {
    fetch: jira.fetch,
    now: () => now,
  });
  return {
    jira,
    tracker,
    later: (ms: number) => {
      now += ms;
    },
    read: (query: { owningTeam?: string } = {}) => tracker.stageHistory(query, { since }),
  };
}
const requestsTo = (jira: ReturnType<typeof fakeJira>, path: string) =>
  jira.calls.filter((call) => call.path === path);
const CHANGELOG = '/rest/api/3/changelog/bulkfetch';
const SEARCH = '/rest/api/3/search/jql';

describe('stage history from the Jira changelog', () => {
  test('gives the times a story entered each stage, through the status map', async () => {
    const { read } = over([issue('CLAIM-1', 'Code Review')], {
      'CLAIM-1': [
        moved(ago(20), 'Backlog', 'Ready for Dev'),
        moved(ago(10), 'Ready for Dev', 'In Dev'),
        moved(ago(2), 'In Dev', 'Code Review'),
      ],
    });
    const { items, notes } = await read();
    expect(notes).toEqual([]);
    expect(items).toEqual([
      {
        key: 'CLAIM-1',
        kind: 'slice',
        owningTeam: 'claims',
        transitions: [
          { stage: 'backlog', at: new Date(ago(30)).toISOString() },
          { stage: 'planning', at: new Date(ago(20)).toISOString() },
          // Code Review reads as in build for a slice: the two steps are one stage.
          { stage: 'in-build', at: new Date(ago(10)).toISOString() },
        ],
      },
    ]);
    for (const item of items) expect(() => StageHistorySchema.parse(item)).not.toThrow();
  });

  test('a story with no changes has stood where it stands since it was created', async () => {
    const { read } = over([issue('CLAIM-1', 'Ready for Dev')]);
    const { items } = await read();
    expect(items[0]?.transitions).toEqual([{ stage: 'planning', at: new Date(ago(30)).toISOString() }]);
  });

  test('reads the changes in order of time whatever order Jira sends them in, and times in any of its forms', async () => {
    const { read } = over([issue('CLAIM-1', 'In Dev')], {
      'CLAIM-1': [
        // Seconds, an ISO time with an offset, and milliseconds.
        { ...moved(0, 'Ready for Dev', 'In Dev'), created: Math.floor(ago(5) / 1000) },
        { ...moved(0, 'Backlog', 'Ready for Dev'), created: jiraTime(ago(9)) },
      ],
    });
    const { items } = await read();
    expect(items[0]?.transitions.map((one) => one.stage)).toEqual(['backlog', 'planning', 'in-build']);
    expect(items[0]?.transitions[2]?.at).toBe(new Date(Math.floor(ago(5) / 1000) * 1000).toISOString());
  });

  test('names nobody: the people in the changelog are not carried, and only status and labels are asked for', async () => {
    const { read, jira } = over([issue('CLAIM-1', 'In Dev', { assignee: { displayName: 'Priya Nair' } })], {
      'CLAIM-1': [moved(ago(5), 'Backlog', 'In Dev')],
    });
    const list = await read();
    expect(JSON.stringify(list)).not.toMatch(/Priya|acc-1|author|assignee/);
    for (const call of requestsTo(jira, CHANGELOG)) {
      expect((call.body as { fieldIds: string[] }).fieldIds).toEqual(['status']);
    }
    for (const call of requestsTo(jira, SEARCH)) {
      const fields = (call.body as { fields: string[] }).fields;
      expect(fields).not.toContain('assignee');
      expect(fields).not.toContain('reporter');
      expect(fields).not.toContain('creator');
    }
  });

  test('a label that names a stage has its say, from when it was put on', async () => {
    const { read, jira } = over(
      [issue('CLAIM-1', 'Backlog', { labels: ['rf-committed'] })],
      {
        'CLAIM-1': [
          {
            created: ago(12),
            items: [{ field: 'labels', fieldId: 'labels', fromString: '', toString: 'rf-proposed' }],
          },
          {
            created: ago(6),
            items: [
              { field: 'labels', fieldId: 'labels', fromString: 'rf-proposed', toString: 'rf-committed' },
            ],
          },
        ],
      },
      { stageLabels: { proposed: 'rf-proposed', committed: 'rf-committed' } },
    );
    const { items } = await read();
    expect(items[0]?.transitions.map((one) => one.stage)).toEqual(['backlog', 'proposed', 'committed']);
    expect((requestsTo(jira, CHANGELOG)[0]?.body as { fieldIds: string[] } | undefined)?.fieldIds).toEqual([
      'status',
      'labels',
    ]);
  });

  test("a status in a ticket's past that is not mapped is never guessed: the ticket is kept from the first stage that is known", async () => {
    const { read } = over([issue('CLAIM-1', 'In Dev'), issue('CLAIM-2', 'In Dev')], {
      'CLAIM-1': [
        moved(ago(9), 'Backlog', 'Waiting on <b>Vendor</b>'),
        moved(ago(5), 'Waiting on <b>Vendor</b>', 'In Dev'),
      ],
      'CLAIM-2': [moved(ago(5), 'Backlog', 'In Dev')],
    });
    const { items, notes } = await read();
    expect(items.map((item) => [item.key, item.partial, item.transitions.map((one) => one.stage)])).toEqual([
      // What it did before the status nobody mapped is not known, so its record starts after it.
      ['CLAIM-1', true, ['in-build']],
      ['CLAIM-2', undefined, ['backlog', 'in-build']],
    ]);
    expect(items[0]?.transitions[0]?.at).toBe(new Date(ago(5)).toISOString());
    expect(notes).toEqual([
      '1 ticket has in its past "Waiting on <b>Vendor</b>", a status that is not mapped to a stage in tracker.statusMap: it is counted only from the first stage that is known after it, so its earlier time is missing from cycle time, throughput and work in progress.',
    ]);
  });

  test('a ticket that stands in a status with no stage is left out, and named', async () => {
    const { read } = over([issue('CLAIM-1', 'Mystery')]);
    const { items, notes } = await read();
    expect(items).toEqual([]);
    expect(notes).toEqual([
      '1 ticket stands in "Mystery", a status that is not mapped to a stage in tracker.statusMap, and is left out of the history.',
    ]);
  });

  test('a blocked status is not a stage: the ticket keeps the stage it had, in one continuous stay, and the blocked time is recorded', async () => {
    const { read } = over(
      [
        issue('CLAIM-1', 'Blocked'),
        issue('CLAIM-2', 'In Dev'),
        issue('CLAIM-3', 'Blocked', { created: jiraTime(ago(4)) }),
      ],
      {
        'CLAIM-1': [
          moved(ago(20), 'Backlog', 'In Dev'),
          moved(ago(9), 'In Dev', 'Blocked'),
          moved(ago(6), 'Blocked', 'In Dev'),
          moved(ago(2), 'In Dev', 'Blocked'),
        ],
        'CLAIM-2': [moved(ago(5), 'Backlog', 'In Dev')],
      },
      { blockedStatuses: ['Blocked'], blockedStage: 'ready' },
    );
    const { items } = await read();
    const at = (days: number) => new Date(ago(days)).toISOString();
    expect(items[0]).toEqual({
      key: 'CLAIM-1',
      kind: 'slice',
      owningTeam: 'claims',
      // No move backwards and no second entry into build: it never left.
      transitions: [
        { stage: 'backlog', at: at(30) },
        { stage: 'in-build', at: at(20) },
      ],
      blocked: [
        { from: at(9), to: at(6) },
        { from: at(2), to: null },
      ],
    });
    // Never blocked, and the tracker can say so.
    expect(items[1]?.blocked).toEqual([]);
    // Created blocked: there is no stage before it, so it stands where the config says a blocked ticket stands.
    expect(items[2]?.transitions).toEqual([{ stage: 'ready', at: at(4) }]);
    expect(items[2]?.blocked).toEqual([{ from: at(4), to: null }]);
  });

  test('where no status means blocked, whether a ticket was blocked is not known, and nothing says "never"', async () => {
    const { read } = over([issue('CLAIM-1', 'In Dev')]);
    expect((await read()).items[0]).not.toHaveProperty('blocked');
  });

  test('a status is matched by its id where the change gives one, so a status since renamed is still mapped', async () => {
    const renamed = (at: number, from: string, to: string, toWas: string): FakeChange => ({
      created: at,
      items: [
        {
          field: 'status',
          fieldId: 'status',
          from: statusId(from),
          fromString: from,
          to: statusId(to),
          toString: toWas,
        },
      ],
    });
    const { read } = over([issue('CLAIM-1', 'Code Review')], {
      // When these were made, In Dev was called "Development": no such name is in the status map.
      'CLAIM-1': [
        renamed(ago(20), 'Backlog', 'In Dev', 'Development'),
        {
          created: ago(5),
          items: [
            {
              field: 'status',
              fieldId: 'status',
              from: statusId('In Dev'),
              fromString: 'Development',
              to: statusId('Code Review'),
              toString: 'Code Review',
            },
          ],
        },
      ],
    });
    const { items, notes } = await read();
    expect(notes).toEqual([]);
    expect(items[0]?.transitions.map((one) => one.stage)).toEqual(['backlog', 'in-build']);
    expect(items[0]?.partial).toBeUndefined();
  });

  test('a former name listed in the status map is mapped too, where the change gives no id', async () => {
    const { read } = over(
      [issue('CLAIM-1', 'In Dev')],
      { 'CLAIM-1': [moved(ago(20), 'Backlog', 'Development'), moved(ago(5), 'Development', 'In Dev')] },
      { statusMap: { ...statusMap, Development: 'in-build' } },
    );
    const { items, notes } = await read();
    expect(notes).toEqual([]);
    expect(items[0]?.transitions.map((one) => one.stage)).toEqual(['backlog', 'in-build']);
  });

  test('a change time that could not be one is an outage, never a crash and never a history', async () => {
    for (const created of [8.7e15, -5, '99999-99-99T00:00:00Z', NOW + 400 * DAY]) {
      const { read } = over([issue('CLAIM-1', 'In Dev')], {
        'CLAIM-1': [{ ...moved(0, 'Backlog', 'In Dev'), created }],
      });
      const error = await read().catch((caught: unknown) => caught);
      expect(error, String(created)).toBeInstanceOf(PortUnavailableError);
      expect(String((error as Error).cause)).toMatch(/a change time that could not be one/);
    }
    // And so is a ticket whose own times cannot be read.
    const { read } = over([issue('CLAIM-1', 'In Dev', { created: 'soon', updated: 'later' })]);
    await expect(read()).rejects.toBeInstanceOf(PortUnavailableError);
  });

  test('says whether defects are read, so that none read is never taken for none raised', async () => {
    const without = over([issue('CLAIM-1', 'In Dev')]);
    expect((await without.read()).defectsRead).toBe(false);
    expect(without.tracker.readsDefects()).toBe(false);
    const withDefects = over([issue('CLAIM-1', 'In Dev')], {}, { defects: {} });
    expect((await withDefects.read()).defectsRead).toBe(true);
    expect(withDefects.tracker.readsDefects()).toBe(true);
  });

  test('a ticket in an ignored status is not in the history; one that passed through one is kept from after it', async () => {
    const { read } = over(
      [issue('CLAIM-1', "Won't Do"), issue('CLAIM-2', 'In Dev')],
      { 'CLAIM-2': [moved(ago(9), "Won't Do", 'In Dev')] },
      { ignoreStatuses: ["Won't Do"] },
    );
    const { items, notes } = await read();
    expect(items.map((item) => [item.key, item.partial, item.transitions.map((one) => one.stage)])).toEqual([
      ['CLAIM-2', true, ['in-build']],
    ]);
    expect(notes.join(' ')).toMatch(
      /1 ticket has in its past "Won't Do", a status in tracker.ignoreStatuses/,
    );
  });

  test('reads what is in flight however old, and what was released only if it changed in the window', async () => {
    const { read, jira } = over([
      issue('CLAIM-1', 'In Dev', { updated: jiraTime(ago(200)), created: jiraTime(ago(300)) }),
      issue('CLAIM-2', 'Released', { updated: jiraTime(ago(10)) }),
      issue('CLAIM-3', 'Released', { updated: jiraTime(ago(200)), created: jiraTime(ago(300)) }),
    ]);
    const { items } = await read();
    expect(items.map((item) => item.key)).toEqual(['CLAIM-1', 'CLAIM-2']);
    const queries = requestsTo(jira, SEARCH).map((call) => (call.body as { jql: string }).jql);
    expect(queries).toHaveLength(2);
    // Whole days back to the start of the window, rounded up.
    expect(queries.join('\n')).toContain('updated >= "-87d"');
  });

  test('never asks for more than the most weeks, whatever is asked of it', async () => {
    const { tracker, jira } = over([issue('CLAIM-1', 'Released')]);
    const list = await tracker.stageHistory({}, { since: new Date(0) });
    expect(Date.parse(list.since)).toBe(Date.parse('2026-11-23T00:00:00.000Z') - MAX_HISTORY_WEEKS * WEEK);
    expect(
      requestsTo(jira, SEARCH)
        .map((call) => (call.body as { jql: string }).jql)
        .join('\n'),
    ).toContain(`updated >= "-${MAX_HISTORY_WEEKS * 7 + 3}d"`);
  });

  test('reads defects too when tracker.defects is set, and not otherwise', async () => {
    const issues = [issue('CLAIM-1', 'In Dev'), issue('CLAIM-9', 'Backlog', {}, 'Bug')];
    const without = await over(issues).read();
    expect(without.items.map((item) => [item.key, item.kind])).toEqual([['CLAIM-1', 'slice']]);
    const withDefects = await over(issues, {}, { defects: {} }).read();
    expect(withDefects.items.map((item) => [item.key, item.kind])).toEqual([
      ['CLAIM-1', 'slice'],
      ['CLAIM-9', 'defect'],
    ]);
  });

  test('narrows stories by the scope that is not a sprint, and never narrows defects', async () => {
    const { read, jira } = over(
      [
        issue('CLAIM-1', 'In Dev', { labels: ['mobile'] }),
        issue('CLAIM-2', 'In Dev'),
        issue('CLAIM-9', 'Backlog', {}, 'Bug'),
      ],
      {},
      { defects: {}, scope: { label: 'mobile', sprints: { board: 7 } } },
      { boards: { 7: { sprints: [] } } },
    );
    const { items } = await read();
    expect(items.map((item) => item.key)).toEqual(['CLAIM-1', 'CLAIM-9']);
    // A window of weeks spans many sprints, so the sprints in scope today are not asked about at all.
    expect(jira.calls.some((call) => call.path.startsWith('/rest/agile/'))).toBe(false);
    expect(requestsTo(jira, SEARCH).some((call) => /sprint/i.test((call.body as { jql: string }).jql))).toBe(
      false,
    );
  });

  test('gives one team its own stories and defects, and no defect that nobody owns', async () => {
    const { read } = over(
      [
        issue('CLAIM-1', 'In Dev'),
        issue('CLAIM-2', 'In Dev', { [TEAM_FIELD]: { id: 't', name: 'sales' } }),
        issue('CLAIM-8', 'Backlog', { [TEAM_FIELD]: null }, 'Bug'),
        issue('CLAIM-9', 'Backlog', {}, 'Bug'),
      ],
      {},
      { defects: {} },
    );
    expect((await read({ owningTeam: 'claims' })).items.map((item) => item.key)).toEqual([
      'CLAIM-1',
      'CLAIM-9',
    ]);
    expect((await read()).items).toHaveLength(4);
  });

  test('is held for minutes: a second asking, and another team, cost Jira nothing', async () => {
    const { read, jira, later, tracker } = over([issue('CLAIM-1', 'In Dev')]);
    await read();
    const first = jira.calls.length;
    // Two searches, the changes, and the site's statuses by id (two requests, held for minutes too).
    expect(first).toBe(5);
    await read();
    await read({ owningTeam: 'claims' });
    expect(jira.calls.length).toBe(first);
    later(HISTORY_KEPT_MS + 1);
    await read();
    expect(jira.calls.length).toBe(first * 2);
    // Something was changed in Jira from here: what is held of the history is dropped.
    tracker.forget();
    await read();
    expect(jira.calls.length).toBe(first * 2 + 3);
  });

  test('askings that arrive together share one reading', async () => {
    const { read, jira } = over([issue('CLAIM-1', 'In Dev')]);
    await Promise.all([read(), read(), read()]);
    expect(jira.calls.length).toBe(5);
  });

  test('reads no more tickets than its cap, most recently changed first, and says so', async () => {
    const many = Array.from({ length: MAX_HISTORY_ISSUES_PER_SEARCH + 5 }, (_, i) =>
      issue(`CLAIM-${i + 1}`, 'In Dev', { updated: jiraTime(ago(1) - i * 1000) }),
    );
    const { read, jira } = over(many);
    const { items, notes } = await read();
    expect(items).toHaveLength(MAX_HISTORY_ISSUES_PER_SEARCH);
    expect(items.some((item) => item.key === 'CLAIM-1')).toBe(true);
    expect(items.some((item) => item.key === `CLAIM-${MAX_HISTORY_ISSUES_PER_SEARCH + 5}`)).toBe(false);
    expect(notes.join(' ')).toMatch(
      new RegExp(
        `Only the ${MAX_HISTORY_ISSUES_PER_SEARCH} stories in flight most recently changed were read`,
      ),
    );
    // Pages of a hundred for the search, and the changes asked for a hundred tickets at a time.
    expect(requestsTo(jira, SEARCH).length).toBeLessThanOrEqual(MAX_HISTORY_ISSUES_PER_SEARCH / 100 + 2);
    expect(requestsTo(jira, CHANGELOG).length).toBe(MAX_HISTORY_ISSUES_PER_SEARCH / 100);
    for (const call of requestsTo(jira, CHANGELOG)) {
      expect((call.body as { issueIdsOrKeys: string[] }).issueIdsOrKeys.length).toBeLessThanOrEqual(100);
    }
  });

  test('stops following pages of changes at its bound, leaves those tickets out and says so', async () => {
    const changes = Array.from({ length: 40 }, (_, i) =>
      moved(ago(20) + i * 60_000, i % 2 ? 'In Dev' : 'Backlog', i % 2 ? 'Backlog' : 'In Dev'),
    );
    const { read, jira } = over(
      [issue('CLAIM-1', 'Backlog'), issue('CLAIM-2', 'In Dev')],
      { 'CLAIM-1': changes, 'CLAIM-2': changes },
      {},
      { changelogPageSize: 2 },
    );
    const { items, notes } = await read();
    expect(items).toEqual([]);
    expect(requestsTo(jira, CHANGELOG).length).toBe(10);
    expect(notes.join(' ')).toMatch(/2 tickets are left out/);
  });

  test('a ticket with more changes than one history holds keeps its latest, marked as one whose beginning is not known', async () => {
    const changes = Array.from({ length: 260 }, (_, i) =>
      moved(ago(20) + i * 60_000, i % 2 ? 'In Dev' : 'Backlog', i % 2 ? 'Backlog' : 'In Dev'),
    );
    const { read } = over([issue('CLAIM-1', 'Backlog')], { 'CLAIM-1': changes });
    const { items } = await read();
    expect(items[0]?.transitions).toHaveLength(200);
    expect(items[0]?.partial).toBe(true);
    expect(items[0]?.transitions.at(-1)?.stage).toBe('backlog');
  });

  test('a failed reading is an outage with a short cause and no secret, and is not held', async () => {
    const { read, jira } = over([issue('CLAIM-1', 'In Dev')]);
    jira.failNext(500);
    const error = await read().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PortUnavailableError);
    expect(String((error as Error).cause)).not.toContain('tok-secret');
    // The next asking reads again.
    expect((await read()).items).toHaveLength(1);
  });

  test('an answer in a shape it does not know is an outage, not a wrong history', async () => {
    const { read } = over([issue('CLAIM-1', 'In Dev')], {}, {}, { changelogAnswer: { values: 'nonsense' } });
    await expect(read()).rejects.toBeInstanceOf(PortUnavailableError);
  });

  test('never follows a redirect and always sets a timeout', async () => {
    const seen: RequestInit[] = [];
    const { jira } = over([issue('CLAIM-1', 'In Dev')]);
    const tracker = new JiraTracker(JiraTrackerConfigSchema.parse(base), credentials, {
      fetch: (input, init) => {
        seen.push(init ?? {});
        return jira.fetch(input, init);
      },
      now: () => NOW,
    });
    await tracker.stageHistory({}, { since });
    expect(seen.length).toBeGreaterThan(0);
    for (const init of seen) {
      expect(init.redirect).toBe('error');
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
  });
});

describe('the history of a slice shown from several stories', () => {
  const platforms = { ios: { prefixes: ['[iOS]'] }, web: { prefixes: ['[Web]'] } };
  const story = (key: string, summary: string, status: string) => issue(key, status, { summary });

  test('stands where its least advanced story stood, and started when its first story started', async () => {
    const { read } = over(
      [
        story('CLAIM-1', '[iOS] Track a claim', 'In Dev'),
        story('CLAIM-2', '[Web] Track a claim', 'Released'),
      ],
      {
        'CLAIM-1': [moved(ago(20), 'Backlog', 'Ready for Dev'), moved(ago(4), 'Ready for Dev', 'In Dev')],
        'CLAIM-2': [
          moved(ago(22), 'Backlog', 'Ready for Dev'),
          moved(ago(15), 'Ready for Dev', 'In Dev'),
          moved(ago(6), 'In Dev', 'Released'),
        ],
      },
      { platformStories: { platforms } },
    );
    const { items, notes } = await read();
    expect(notes).toEqual([]);
    expect(items).toHaveLength(1);
    const at = (days: number) => new Date(ago(days)).toISOString();
    expect(items[0]).toEqual({
      key: 'CLAIM-1',
      kind: 'slice',
      owningTeam: 'claims',
      // Backlog while either was; planning once both were; in build once the last of them was.
      transitions: [
        { stage: 'backlog', at: at(30) },
        { stage: 'planning', at: at(20) },
        { stage: 'in-build', at: at(4) },
      ],
      firstEntered: { backlog: at(30), planning: at(22), 'in-build': at(15), released: at(6) },
    });
  });

  test('a story that joins the slice later is marked, so that the step back is not taken for rework', async () => {
    const { read } = over(
      [
        story('CLAIM-1', '[iOS] Track a claim', 'Released'),
        // Raised after the first story was already out.
        issue('CLAIM-2', 'Ready for Dev', { summary: '[Web] Track a claim', created: jiraTime(ago(3)) }),
      ],
      { 'CLAIM-1': [moved(ago(20), 'Backlog', 'In Dev'), moved(ago(10), 'In Dev', 'Released')] },
      { platformStories: { platforms } },
    );
    const { items } = await read();
    const at = (days: number) => new Date(ago(days)).toISOString();
    expect(items[0]?.transitions).toEqual([
      { stage: 'backlog', at: at(30) },
      { stage: 'in-build', at: at(20) },
      { stage: 'released', at: at(10) },
      { stage: 'planning', at: at(3), joined: true },
    ]);
  });

  test('a story of the group that could not be read leaves the slice out, and says so', async () => {
    const { read } = over(
      [
        story('CLAIM-1', '[iOS] Track a claim', 'In Dev'),
        // Released long ago and untouched since: outside what the history reads.
        issue('CLAIM-2', 'Released', {
          summary: '[Web] Track a claim',
          updated: jiraTime(ago(200)),
          created: jiraTime(ago(300)),
        }),
      ],
      {},
      { platformStories: { platforms } },
    );
    const { items, notes } = await read();
    expect(items).toEqual([]);
    expect(notes.join(' ')).toMatch(/1 slice shown from several stories is left out/);
  });
});
