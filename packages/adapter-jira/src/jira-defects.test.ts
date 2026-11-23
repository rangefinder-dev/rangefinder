import { sampleData } from '@rangefinder-dev/adapter-memory';
import { DefectSchema } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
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
const base = {
  kind: 'jira',
  baseUrl: 'https://example.atlassian.net',
  projectKey: 'CLAIM',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap,
  owningTeamField: TEAM_FIELD,
  rankField: RANK_FIELD,
};
const config = (overrides: Record<string, unknown> = {}) =>
  JiraTrackerConfigSchema.parse({ ...base, defects: {}, ...overrides });
const credentials = { email: 'bot@example.com', token: 'tok-secret' };
const seed = () => singleProjectSeed(sampleData());

function make(options: Parameters<typeof fakeJira>[1] = {}, overrides: Record<string, unknown> = {}) {
  const jira = fakeJira(seed(), options);
  const tracker = new JiraTracker(config(overrides), credentials, { fetch: jira.fetch });
  return { jira, tracker };
}
/** A tracker over a project that holds only these issues. */
function over(issues: JiraIssue[], overrides: Record<string, unknown> = {}, pageSize = 100) {
  const jira = fakeJira({ features: [], slices: [], tasks: [] }, { extraIssues: issues, pageSize });
  const tracker = new JiraTracker(config(overrides), credentials, { fetch: jira.fetch });
  return { jira, tracker };
}

const bug = (key: string, status: string, extra: Record<string, unknown> = {}): JiraIssue => ({
  key,
  fields: {
    summary: `Bug ${key}`,
    issuetype: { name: 'Bug', subtask: false },
    status: { name: status },
    priority: { name: 'Medium' },
    updated: '2026-11-20T10:00:00.000+1100',
    ...extra,
  },
});
const searches = (jira: ReturnType<typeof fakeJira>) =>
  jira.calls.filter((call) => call.path === '/rest/api/3/search/jql');

describe('the tracker.defects setting', () => {
  test('is absent unless given, and then defaults to the Bug type with Highest and High urgent', () => {
    expect(JiraTrackerConfigSchema.parse(base).defects).toBeUndefined();
    expect(config().defects).toEqual({ issueType: 'Bug', urgentPriorities: ['Highest', 'High'] });
    expect(config({ defects: { issueType: 'Defect', urgentPriorities: [] } }).defects).toEqual({
      issueType: 'Defect',
      urgentPriorities: [],
    });
  });

  test('is a strict object: an unknown setting is refused', () => {
    const parsed = JiraTrackerConfigSchema.safeParse({ ...base, defects: { issuetype: 'Bug' } });
    expect(parsed.success).toBe(false);
  });

  test('takes 0 to 10 priority names, each one short line, and keeps a name given twice once', () => {
    const names = (urgentPriorities: unknown) =>
      JiraTrackerConfigSchema.safeParse({ ...base, defects: { urgentPriorities } });
    expect(names(Array.from({ length: 11 }, (_, i) => `P${i}`)).success).toBe(false);
    expect(names(Array.from({ length: 10 }, (_, i) => `P${i}`)).success).toBe(true);
    expect(names(['']).success).toBe(false);
    expect(names(['a\nb']).success).toBe(false);
    expect(names(['x'.repeat(101)]).success).toBe(false);
    expect(
      config({ defects: { urgentPriorities: [' High ', 'HIGH', 'P1'] } }).defects?.urgentPriorities,
    ).toEqual(['High', 'P1']);
  });

  test('refuses a defect type that is the slice type or the task type, whatever its letter case, and says which', () => {
    const asSlice = JiraTrackerConfigSchema.safeParse({ ...base, defects: { issueType: 'story' } });
    expect(asSlice.success).toBe(false);
    expect(asSlice.error?.issues[0]?.path).toEqual(['defects', 'issueType']);
    expect(asSlice.error?.issues[0]?.message).toMatch(/also tracker\.issueTypes\.slice/);
    const asTask = JiraTrackerConfigSchema.safeParse({
      ...base,
      issueTypes: { task: 'Bug' },
      defects: {},
    });
    expect(asTask.error?.issues[0]?.message).toMatch(/also tracker\.issueTypes\.task/);
  });
});

describe('without tracker.defects', () => {
  test('there are no defects, and Jira is asked nothing', async () => {
    const jira = fakeJira(seed());
    const tracker = new JiraTracker(JiraTrackerConfigSchema.parse(base), credentials, { fetch: jira.fetch });
    expect(await tracker.listDefects({})).toEqual({ defects: [], problems: [] });
    expect(await tracker.listDefects({ owningTeam: 'claims' })).toEqual({ defects: [], problems: [] });
    expect(jira.calls).toEqual([]);
  });

  test('listing slices asks exactly what it asks with the setting: defects cost the slices nothing', async () => {
    const without = fakeJira(seed());
    await new JiraTracker(JiraTrackerConfigSchema.parse(base), credentials, {
      fetch: without.fetch,
    }).listSlices({});
    const withIt = make();
    await withIt.tracker.listSlices({});
    expect(withIt.jira.calls.map((call) => [call.path, call.body])).toEqual(
      without.calls.map((call) => [call.path, call.body]),
    );
  });
});

describe('listing defects', () => {
  test('reads the sample’s defects as the schema holds them: priority, urgency, team, feature, blockers, address', async () => {
    const { tracker } = make();
    const list = await tracker.listDefects({});
    const expected = (seed().defects ?? [])
      .map((d) => d.key)
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    expect(list.defects.map((d) => d.key)).toEqual(expected);
    expect(list.problems).toEqual([]);
    for (const defect of list.defects) DefectSchema.parse(defect);
    const urgent = list.defects.find((d) => d.urgent);
    expect(urgent).toMatchObject({
      title: 'Receipt photo upload fails on a slow connection',
      stage: 'in-build',
      priority: 'Highest',
      owningTeam: 'claims',
      featureKey: 'CLAIM-102',
      updatedAt: '2026-11-22T04:20:00.000Z',
      url: `https://example.atlassian.net/browse/${urgent?.key}`,
    });
    expect(list.defects.find((d) => d.blockers.length > 0)?.blockers[0]).toMatchObject({ key: 'LEGAL-4' });
  });

  test('is one bounded search, newest issue first, for only the fields a defect needs', async () => {
    const { jira, tracker } = over([bug('CLAIM-1', 'In Dev')], { flaggedField: FLAG_FIELD });
    await tracker.listDefects({});
    expect(jira.calls).toHaveLength(1);
    expect(jira.calls[0]?.body).toMatchObject({
      jql: 'project = "CLAIM" AND issuetype = "Bug" AND status NOT IN ("Released") ORDER BY key DESC',
      fields: [
        'summary',
        'status',
        'issuetype',
        'priority',
        'updated',
        'parent',
        'issuelinks',
        TEAM_FIELD,
        FLAG_FIELD,
      ],
      maxResults: 100,
    });
    expect(jira.calls[0]?.headers.authorization).toMatch(/^Basic /);
  });

  test('is not narrowed by tracker.scope: no clause, label, feature or sprint, and the board is never asked', async () => {
    const issues = [bug('CLAIM-1', 'Ready for Dev'), bug('CLAIM-2', 'In Dev', { labels: ['pilot'] })];
    const jira = fakeJira(
      { features: [], slices: [], tasks: [] },
      {
        extraIssues: issues,
        scopeClauses: { 'labels = "nothing"': () => false },
        boards: { 7: { sprints: [{ id: 1, state: 'active', name: 'Sprint 1' }] } },
      },
    );
    const tracker = new JiraTracker(
      config({
        scope: {
          jql: 'labels = "nothing"',
          label: 'pilot',
          features: ['CLAIM-100'],
          sprints: { board: 7, orJql: 'labels = "nothing"' },
        },
      }),
      credentials,
      { fetch: jira.fetch },
    );
    expect((await tracker.listDefects({})).defects.map((d) => d.key)).toEqual(['CLAIM-1', 'CLAIM-2']);
    expect(jira.calls.map((call) => call.path)).toEqual(['/rest/api/3/search/jql']);
    expect(jira.calls[0]?.body.jql).toBe(
      'project = "CLAIM" AND issuetype = "Bug" AND status NOT IN ("Released") ORDER BY key DESC',
    );
  });

  test('uses the configured issue type, and leaves out every other type', async () => {
    const { jira, tracker } = over(
      [
        bug('CLAIM-1', 'Ready for Dev', { issuetype: { name: 'Defect' } }),
        bug('CLAIM-2', 'Ready for Dev'),
        bug('CLAIM-3', 'Ready for Dev', { issuetype: { name: 'Story' } }),
      ],
      { defects: { issueType: 'Defect' } },
    );
    expect((await tracker.listDefects({})).defects.map((d) => d.key)).toEqual(['CLAIM-1']);
    expect(jira.calls[0]?.body.jql).toContain('issuetype = "Defect"');
  });

  test('leaves out released defects and ignored statuses in the query, and shows a blocked status at the blocked stage', async () => {
    const { jira, tracker } = over(
      [
        bug('CLAIM-1', 'Released'),
        bug('CLAIM-2', 'Bin'),
        bug('CLAIM-3', 'On hold'),
        bug('CLAIM-4', 'Code Review'),
      ],
      { ignoreStatuses: ['Bin'], blockedStatuses: ['On hold'], blockedStage: 'in-testing' },
    );
    const list = await tracker.listDefects({});
    expect(list.defects.map((d) => [d.key, d.stage])).toEqual([
      ['CLAIM-3', 'in-testing'],
      ['CLAIM-4', 'in-review'],
    ]);
    expect(list.defects[0]?.blockers).toEqual([{ key: null, title: 'In the "On hold" status', url: null }]);
    expect(list.problems).toEqual([]);
    expect(jira.calls[0]?.body.jql).toContain('status NOT IN ("Released", "Bin")');
  });

  test('hides a defect in an unmapped status and counts it in a problem of defects', async () => {
    const { tracker } = over([
      bug('CLAIM-1', 'Triage'),
      bug('CLAIM-2', 'Triage'),
      bug('CLAIM-3', 'Reopened'),
      bug('CLAIM-4', 'Ready for Dev'),
    ]);
    const list = await tracker.listDefects({});
    expect(list.defects.map((d) => d.key)).toEqual(['CLAIM-4']);
    expect(list.problems).toEqual([
      {
        code: 'unmapped_status',
        message: '1 defect is hidden: the Jira status "Reopened" is not mapped to a stage.',
        status: 'Reopened',
        count: 1,
        of: 'defect',
      },
      {
        code: 'unmapped_status',
        message: '2 defects are hidden: the Jira status "Triage" is not mapped to a stage.',
        status: 'Triage',
        count: 2,
        of: 'defect',
      },
    ]);
  });

  test('for a team, returns that team’s defects and those with no team, and not another team’s', async () => {
    const { tracker } = over([
      bug('CLAIM-1', 'Ready for Dev', { [TEAM_FIELD]: { name: 'claims' } }),
      bug('CLAIM-2', 'Ready for Dev', { [TEAM_FIELD]: { name: 'sales' } }),
      bug('CLAIM-3', 'Ready for Dev', { [TEAM_FIELD]: null }),
      bug('CLAIM-4', 'Ready for Dev'),
    ]);
    const mine = await tracker.listDefects({ owningTeam: 'claims' });
    expect(mine.defects.map((d) => [d.key, d.owningTeam])).toEqual([
      ['CLAIM-1', 'claims'],
      ['CLAIM-3', null],
      ['CLAIM-4', null],
    ]);
    expect((await tracker.listDefects({})).defects).toHaveLength(4);
  });

  test('calls a defect urgent by its priority name, ignoring letter case; one with no priority is not urgent', async () => {
    const issues = [
      bug('CLAIM-1', 'Ready for Dev', { priority: { name: 'HIGHEST' } }),
      bug('CLAIM-2', 'Ready for Dev', { priority: { name: 'high' } }),
      bug('CLAIM-3', 'Ready for Dev', { priority: { name: 'Medium' } }),
      bug('CLAIM-4', 'Ready for Dev', { priority: null }),
      bug('CLAIM-5', 'Ready for Dev', { priority: { name: 'P1' } }),
      bug('CLAIM-6', 'Ready for Dev', { priority: 'High' }),
    ];
    const byDefault = (await over(issues).tracker.listDefects({})).defects;
    expect(byDefault.map((d) => [d.priority, d.urgent])).toEqual([
      ['HIGHEST', true],
      ['high', true],
      ['Medium', false],
      [null, false],
      ['P1', false],
      // Not the shape Jira gives a priority: it is not read, and nothing is guessed from it.
      [null, false],
    ]);
    const named = over(issues, { defects: { urgentPriorities: ['p1'] } });
    expect((await named.tracker.listDefects({})).defects.filter((d) => d.urgent).map((d) => d.key)).toEqual([
      'CLAIM-5',
    ]);
    const none = over(issues, { defects: { urgentPriorities: [] } });
    expect((await none.tracker.listDefects({})).defects.some((d) => d.urgent)).toBe(false);
  });

  test('reads blockers from links and the flag, as a slice’s are read', async () => {
    const { tracker } = over(
      [
        bug('CLAIM-1', 'Ready for Dev', {
          issuelinks: [blockedByLink('OPS-9', 'Test data')],
          [FLAG_FIELD]: [{ value: 'Impediment' }],
        }),
      ],
      { flaggedField: FLAG_FIELD },
    );
    expect((await tracker.listDefects({})).defects[0]?.blockers).toEqual([
      { key: 'OPS-9', title: 'Test data', url: 'https://example.atlassian.net/browse/OPS-9' },
      { key: null, title: 'Flagged in Jira', url: null },
    ]);
  });

  test('takes the feature from a parent of the feature type only, and leaves a defect raised as a sub-task where it is', async () => {
    const { tracker } = over([
      bug('CLAIM-1', 'Ready for Dev', {
        parent: { key: 'CLAIM-100', fields: { issuetype: { name: 'Epic' } } },
      }),
      bug('CLAIM-2', 'Ready for Dev', {
        parent: { key: 'CLAIM-50', fields: { issuetype: { name: 'Story' } } },
      }),
      bug('CLAIM-3', 'Ready for Dev', {
        issuetype: { name: 'Bug', subtask: true },
        parent: { key: 'CLAIM-50', fields: { issuetype: { name: 'Story' } } },
      }),
    ]);
    expect((await tracker.listDefects({})).defects.map((d) => [d.key, d.featureKey])).toEqual([
      ['CLAIM-1', 'CLAIM-100'],
      ['CLAIM-2', null],
    ]);
  });

  test('keeps the 200 most recently updated when there are more, in key order, and says it cut', async () => {
    const issues = Array.from({ length: 205 }, (_, i) =>
      // The five with the lowest numbers are the most recently updated; the next five the oldest.
      bug(`CLAIM-${i + 1}`, 'Ready for Dev', {
        updated:
          i < 5
            ? '2026-11-22T10:00:00.000+1100'
            : i < 10
              ? '2026-01-01T10:00:00.000+1100'
              : '2026-11-20T10:00:00.000+1100',
      }),
    );
    const { jira, tracker } = over(issues);
    const list = await tracker.listDefects({});
    expect(list.defects).toHaveLength(200);
    const keys = list.defects.map((d) => d.key);
    expect(keys.slice(0, 6)).toEqual(['CLAIM-1', 'CLAIM-2', 'CLAIM-3', 'CLAIM-4', 'CLAIM-5', 'CLAIM-11']);
    expect(list.problems).toEqual([
      {
        code: 'too_many_defects',
        message: 'Only the 200 most recently updated defects are shown: Jira has more that are not released.',
      },
    ]);
    expect(searches(jira)).toHaveLength(3);
  });

  test('exactly 200 is not a cut', async () => {
    const issues = Array.from({ length: 200 }, (_, i) => bug(`CLAIM-${i + 1}`, 'Ready for Dev'));
    expect((await over(issues).tracker.listDefects({})).problems).toEqual([]);
  });

  test('looks through no more than 2,000 defects, and says so when Jira has more', async () => {
    const issues = Array.from({ length: 2003 }, (_, i) =>
      bug(`CLAIM-${i + 1}`, 'Ready for Dev', { [TEAM_FIELD]: { name: i % 100 === 0 ? 'claims' : 'sales' } }),
    );
    const { jira, tracker } = over(issues);
    const list = await tracker.listDefects({ owningTeam: 'claims' });
    // From the highest number down: CLAIM-1 is past the 2,000 looked through.
    expect(list.defects.map((d) => d.key)).not.toContain('CLAIM-1');
    expect(list.defects.map((d) => d.key)).toContain('CLAIM-2001');
    expect(list.problems.map((p) => p.code)).toEqual(['too_many_defects']);
    expect(list.problems[0]?.message).toMatch(
      /^Only the 2000 defects with the highest issue numbers were looked through/,
    );
    expect(searches(jira).length).toBeLessThanOrEqual(21);
  });

  test('does not trust an answer looser than the question: another project, another type, an ignored or released status', async () => {
    const loose = [
      bug('OTHER-1', 'Ready for Dev'),
      bug('CLAIM-2', 'Ready for Dev', { issuetype: { name: 'Story' } }),
      bug('CLAIM-3', 'Bin'),
      bug('CLAIM-4', 'Released'),
      bug('CLAIM-5', 'Ready for Dev'),
      bug('CLAIM-5', 'Ready for Dev'),
    ];
    const fetchImpl = async () =>
      new Response(JSON.stringify({ issues: loose, isLast: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    const tracker = new JiraTracker(config({ ignoreStatuses: ['Bin'] }), credentials, {
      fetch: fetchImpl as typeof fetch,
    });
    const list = await tracker.listDefects({});
    expect(list.defects.map((d) => d.key)).toEqual(['CLAIM-5']);
    expect(list.problems).toEqual([]);
  });

  test('an outage is a PortUnavailableError with a short cause and no secret', async () => {
    const { jira, tracker } = make();
    jira.failNext(503);
    const error = await tracker.listDefects({}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PortUnavailableError);
    expect(String((error as PortUnavailableError).cause)).toContain('Jira answered 503');
    expect(JSON.stringify(error) + String((error as Error).cause)).not.toMatch(/tok-secret|secret detail/);
  });

  test('a refused query names tracker.defects.issueType as the likely cause', async () => {
    const { jira, tracker } = make();
    jira.failNext(400, { errorMessages: ["The value 'Bug' does not exist for the field 'issuetype'."] });
    const error = (await tracker.listDefects({}).catch((e: unknown) => e)) as PortUnavailableError;
    expect(error).toBeInstanceOf(PortUnavailableError);
    expect(String(error.cause)).toMatch(/tracker\.defects\.issueType.*likely cause.*does not exist/);
  });

  test('a refused status name is blamed on the status settings, not on the defect type', async () => {
    const { jira, tracker } = make();
    jira.failNext(400, { errorMessages: ["The value 'Bin' does not exist for the field 'status'."] });
    const error = (await tracker.listDefects({}).catch((e: unknown) => e)) as PortUnavailableError;
    expect(String(error.cause)).toMatch(/tracker\.ignoreStatuses or tracker\.statusMap/);
    expect(String(error.cause)).not.toMatch(/tracker\.defects/);
  });
});
