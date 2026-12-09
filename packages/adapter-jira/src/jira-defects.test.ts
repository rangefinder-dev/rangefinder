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
    // The issue type is compared with what Jira sends too, so it is held to the same rule.
    const type = (issueType: unknown) =>
      JiraTrackerConfigSchema.safeParse({ ...base, defects: { issueType } });
    expect(type('Production\nBug').success).toBe(false);
    expect(type('Bug\u2028x').success).toBe(false);
    expect(type('x'.repeat(101)).success).toBe(false);
    expect(type(' Production Bug ').data?.defects?.issueType).toBe('Production Bug');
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
      jql: 'project = "CLAIM" AND issuetype = "Bug" AND status NOT IN ("Released", "Closed") ORDER BY key DESC',
      fields: [
        'summary',
        'status',
        'issuetype',
        'priority',
        'updated',
        'parent',
        'issuelinks',
        // The releases it was raised against: its affected versions and its fix versions.
        'versions',
        'fixVersions',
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
      'project = "CLAIM" AND issuetype = "Bug" AND status NOT IN ("Released", "Closed") ORDER BY key DESC',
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
    expect(jira.calls[0]?.body.jql).toContain('status NOT IN ("Released", "Closed", "Bin")');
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

  test('lists defects at Deployed with the rest, for the Release board, and counts them apart', async () => {
    const { tracker } = over([
      bug('CLAIM-1', 'Proved'),
      bug('CLAIM-2', 'Deployed'),
      bug('CLAIM-3', 'Deployed', { priority: { name: 'Highest' } }),
      bug('CLAIM-4', 'In Dev'),
    ]);
    const list = await tracker.listDefects({});
    expect(list.defects.map((d) => [d.key, d.stage, d.urgent])).toEqual([
      ['CLAIM-1', 'proved', false],
      ['CLAIM-2', 'deployed', false],
      ['CLAIM-3', 'deployed', true],
      ['CLAIM-4', 'in-build', false],
    ]);
    for (const defect of list.defects) DefectSchema.parse(defect);
    // The tally by stage is of the Team board's defects; those past it are one number.
    expect(list.tally).toEqual({
      byStage: [
        { stage: 'in-build', count: 1, urgent: 0, noTeam: 1 },
        { stage: 'proved', count: 1, urgent: 0, noTeam: 1 },
      ],
      pastBoard: 2,
      pastBoardUrgent: 1,
    });
    expect(list.problems).toEqual([]);
  });

  test('keeps at most 200 in release testing, urgent first and then the most recently updated, counts them all, and says so of the Release board', async () => {
    const issues = Array.from({ length: 203 }, (_, i) =>
      bug(`CLAIM-${i + 1}`, 'Deployed', {
        // The first is urgent and the oldest of all; the next three are old and not urgent, and are cut.
        priority: { name: i === 0 ? 'High' : 'Medium' },
        updated:
          i === 0
            ? '2025-01-01T10:00:00.000+1100'
            : i < 4
              ? '2026-01-01T10:00:00.000+1100'
              : '2026-11-20T10:00:00.000+1100',
      }),
    );
    const { tracker } = over([...issues, bug('CLAIM-500', 'In Dev')]);
    const list = await tracker.listDefects({});
    const keys = list.defects.map((d) => d.key);
    expect(keys).toHaveLength(201);
    expect(keys.slice(0, 3)).toEqual(['CLAIM-1', 'CLAIM-5', 'CLAIM-6']);
    // What the Team board shows keeps its own room.
    expect(keys.at(-1)).toBe('CLAIM-500');
    expect(list.tally?.pastBoard).toBe(203);
    expect(list.tally?.pastBoardUrgent).toBe(1);
    expect(list.problems).toEqual([
      {
        code: 'too_many_defects',
        // Its own kind of cut: the Team board never says it, and `check` has words of its own for it.
        cut: 'release-listed',
        count: 3,
        message:
          'Only 200 of the 203 defects at Deployed are listed on the Release board, the urgent ones first and then the most recently updated. The 3 not listed are still counted.',
      },
    ]);
  });

  test('a defect ready for release survives the Team board’s cut, however many urgent defects there are: it is on both boards', async () => {
    const issues = [
      // Old and not urgent: by urgency and age alone, the first to be cut.
      ...Array.from({ length: 3 }, (_, i) =>
        bug(`CLAIM-${i + 1}`, 'Proved', { updated: '2025-01-01T10:00:00.000+1100' }),
      ),
      ...Array.from({ length: 250 }, (_, i) =>
        bug(`CLAIM-${i + 100}`, 'In Dev', { priority: { name: 'Highest' } }),
      ),
    ];
    const list = await over(issues).tracker.listDefects({});
    expect(list.defects).toHaveLength(200);
    expect(list.defects.filter((d) => d.stage === 'proved').map((d) => d.key)).toEqual([
      'CLAIM-1',
      'CLAIM-2',
      'CLAIM-3',
    ]);
    expect(list.tally).toEqual({
      byStage: [
        { stage: 'in-build', count: 250, urgent: 250, noTeam: 250 },
        { stage: 'proved', count: 3, urgent: 0, noTeam: 3 },
      ],
      pastBoard: 0,
      pastBoardUrgent: 0,
    });
    // Only the Team board's list was cut, and the words say which board and what was kept.
    expect(list.problems).toEqual([
      {
        code: 'too_many_defects',
        cut: 'listed',
        count: 53,
        message:
          'Only 200 of the 253 defects on the Team board are listed: those at Proved, which the Release board lists too, then the urgent ones, then the most recently updated. The 53 not listed, 53 of them urgent, are still counted.',
      },
    ]);
  });

  test('more than 200 ready for release is a cut of both boards, each said in its own words; release testing is not squeezed', async () => {
    const issues = [
      ...Array.from({ length: 202 }, (_, i) =>
        bug(`CLAIM-${i + 1}`, 'Proved', {
          priority: { name: i === 0 ? 'High' : 'Medium' },
          updated: i < 3 ? '2025-01-01T10:00:00.000+1100' : '2026-11-20T10:00:00.000+1100',
        }),
      ),
      bug('CLAIM-900', 'Deployed'),
      bug('CLAIM-901', 'In Dev', { priority: { name: 'Highest' } }),
    ];
    const list = await over(issues).tracker.listDefects({});
    const at = (stage: string) => list.defects.filter((d) => d.stage === stage).map((d) => d.key);
    expect(at('proved')).toHaveLength(200);
    // The urgent one is kept though it is the oldest; the two old ones that are not urgent are cut.
    expect(at('proved').slice(0, 2)).toEqual(['CLAIM-1', 'CLAIM-4']);
    expect(at('deployed')).toEqual(['CLAIM-900']);
    expect(at('in-build')).toEqual([]);
    expect(list.problems).toEqual([
      {
        code: 'too_many_defects',
        cut: 'listed',
        count: 3,
        message:
          'Only 200 of the 203 defects on the Team board are listed: those at Proved, which the Release board lists too, then the urgent ones, then the most recently updated. The 3 not listed, 1 of them urgent, are still counted.',
      },
      {
        code: 'too_many_defects',
        cut: 'release-listed',
        count: 2,
        message:
          'Only 200 of the 202 defects at Proved are listed on the Release board, the urgent ones first and then the most recently updated. The 2 not listed are still counted.',
      },
    ]);
  });

  test('when there are more than 200, keeps every urgent one first and then the most recently updated, and counts them all', async () => {
    const issues = [
      // Past the Team board: they have room of their own, and must not use up any of the 200.
      ...Array.from({ length: 30 }, (_, i) =>
        bug(`CLAIM-${i + 1000}`, 'Deployed', { updated: '2026-11-23T10:00:00.000+1100' }),
      ),
      ...Array.from({ length: 205 }, (_, i) =>
        bug(`CLAIM-${i + 1}`, i < 100 ? 'Ready for Dev' : 'In Dev', {
          // The first three are urgent and the oldest of all; the next five are the newest; the five
          // after those are old and not urgent, and are the ones cut.
          priority: { name: i < 3 ? 'High' : 'Medium' },
          updated:
            i < 3
              ? '2025-01-01T10:00:00.000+1100'
              : i < 8
                ? '2026-11-22T10:00:00.000+1100'
                : i < 13
                  ? '2026-01-01T10:00:00.000+1100'
                  : '2026-11-20T10:00:00.000+1100',
        }),
      ),
    ];
    const { jira, tracker } = over(issues);
    const list = await tracker.listDefects({});
    expect(list.defects).toHaveLength(230);
    const keys = list.defects.map((d) => d.key);
    expect(keys.slice(0, 9)).toEqual([
      'CLAIM-1',
      'CLAIM-2',
      'CLAIM-3',
      'CLAIM-4',
      'CLAIM-5',
      'CLAIM-6',
      'CLAIM-7',
      'CLAIM-8',
      'CLAIM-14',
    ]);
    expect(keys.filter((key) => Number(key.slice(6)) >= 1000)).toHaveLength(30);
    // Every defect on the board is counted, listed or not.
    expect(list.tally).toEqual({
      byStage: [
        { stage: 'ready', count: 100, urgent: 3, noTeam: 100 },
        { stage: 'in-build', count: 105, urgent: 0, noTeam: 105 },
      ],
      pastBoard: 30,
      pastBoardUrgent: 0,
    });
    expect(list.problems).toEqual([
      {
        code: 'too_many_defects',
        cut: 'listed',
        count: 5,
        message:
          'Only 200 of the 205 defects on the Team board are listed: the urgent ones first, then the most recently updated. The 5 not listed are still counted.',
      },
    ]);
    expect(searches(jira)).toHaveLength(3);
  });

  test('says so when even the urgent ones do not all fit, and when none is urgent', async () => {
    const urgent = Array.from({ length: 203 }, (_, i) =>
      bug(`CLAIM-${i + 1}`, 'In Dev', { priority: { name: i < 202 ? 'Highest' : 'Low' } }),
    );
    expect((await over(urgent).tracker.listDefects({})).problems[0]?.message).toBe(
      'Only 200 of the 203 defects on the Team board are listed: the urgent ones first, then the most recently updated. The 3 not listed, 2 of them urgent, are still counted.',
    );
    const one = Array.from({ length: 201 }, (_, i) =>
      bug(`CLAIM-${i + 1}`, 'In Dev', { priority: { name: 'Highest' } }),
    );
    expect((await over(one).tracker.listDefects({})).problems[0]?.message).toBe(
      'Only 200 of the 201 defects on the Team board are listed: the urgent ones first, then the most recently updated. The 1 not listed, which is urgent, is still counted.',
    );
    const none = Array.from({ length: 201 }, (_, i) => bug(`CLAIM-${i + 1}`, 'In Dev'));
    expect((await over(none).tracker.listDefects({})).problems[0]?.message).toBe(
      'Only 200 of the 201 defects on the Team board are listed: the urgent ones first, then the most recently updated. The 1 not listed is still counted.',
    );
  });

  test('exactly 200 is not a cut', async () => {
    const issues = Array.from({ length: 200 }, (_, i) => bug(`CLAIM-${i + 1}`, 'Ready for Dev'));
    expect((await over(issues).tracker.listDefects({})).problems).toEqual([]);
  });

  test('looks through no more than 2,000 defects, keeps what it found, and says the rest are neither shown nor counted', async () => {
    const issues = Array.from({ length: 2003 }, (_, i) =>
      bug(`CLAIM-${i + 1}`, 'Ready for Dev', { [TEAM_FIELD]: { name: i % 100 === 0 ? 'claims' : 'sales' } }),
    );
    const { jira, tracker } = over(issues);
    const list = await tracker.listDefects({ owningTeam: 'claims' });
    // From the highest number down: CLAIM-1 is past the 2,000 looked through.
    expect(list.defects.map((d) => d.key)).not.toContain('CLAIM-1');
    expect(list.defects.map((d) => d.key)).toContain('CLAIM-2001');
    expect(list.problems).toEqual([
      {
        code: 'too_many_defects',
        cut: 'scanned',
        message:
          'The list of defects is partial: only the 2000 with the highest issue numbers were looked through. Jira has more that are not released, and those are neither shown nor counted.',
      },
    ]);
    expect(list.tally?.byStage).toEqual([{ stage: 'ready', count: 20, urgent: 0, noTeam: 0 }]);
    expect(searches(jira).length).toBeLessThanOrEqual(21);
  });

  test('a search that runs out of time keeps the defects already read, and says the list is partial', async () => {
    const issues = Array.from({ length: 250 }, (_, i) => bug(`CLAIM-${i + 1}`, 'In Dev'));
    const jira = fakeJira({ features: [], slices: [], tasks: [] }, { extraIssues: issues, pageSize: 100 });
    // Each page takes longer than the whole search is allowed.
    let now = 0;
    const slow: typeof fetch = async (input, init) => {
      const answer = await jira.fetch(input, init);
      now += 10 * 60 * 1000;
      return answer;
    };
    const tracker = new JiraTracker(config(), credentials, { fetch: slow, now: () => now });
    const list = await tracker.listDefects({});
    expect(list.defects).toHaveLength(100);
    expect(list.defects[0]?.key).toBe('CLAIM-151');
    expect(list.tally).toEqual({
      byStage: [{ stage: 'in-build', count: 100, urgent: 0, noTeam: 100 }],
      pastBoard: 0,
      pastBoardUrgent: 0,
    });
    expect(list.problems).toEqual([
      {
        code: 'too_many_defects',
        cut: 'partial',
        message:
          'The list of defects is partial: Jira took too long, and only the 100 looked through before the time ran out are shown and counted.',
      },
    ]);
  });

  test('a search that runs out of time before anything was read is still a failure', async () => {
    const jira = fakeJira({ features: [], slices: [], tasks: [] }, { extraIssues: [] });
    const tracker = new JiraTracker(config(), credentials, { fetch: jira.fetch });
    jira.failNext('network');
    await expect(tracker.listDefects({})).rejects.toBeInstanceOf(PortUnavailableError);
  });

  test('a defect type that is a sub-task type on the site is a problem, not an empty list', async () => {
    const sub = (key: string) =>
      bug(key, 'In Dev', {
        issuetype: { name: 'Bug', subtask: true },
        parent: { key: 'CLAIM-50', fields: { issuetype: { name: 'Story' } } },
      });
    const list = await over([sub('CLAIM-1'), sub('CLAIM-2')]).tracker.listDefects({});
    expect(list.defects).toEqual([]);
    expect(list.problems).toEqual([
      {
        code: 'defects_unavailable',
        count: 2,
        message:
          'No defects are shown: the issue type "Bug" (tracker.defects.issueType) is a sub-task type on this Jira site, so its 2 tickets are tasks of their stories. Set tracker.defects.issueType to the type defects are raised as on their own.',
      },
    ]);
    // Where the site has defects of that name standing on their own as well, the sub-tasks are left
    // as tasks of their stories, as they always were, and nothing is wrong.
    const mixed = await over([sub('CLAIM-1'), bug('CLAIM-2', 'In Dev')]).tracker.listDefects({});
    expect(mixed.defects.map((d) => d.key)).toEqual(['CLAIM-2']);
    expect(mixed.problems).toEqual([]);
  });

  test('says whether teams are known: only with a team field can a defect be called unrouted', async () => {
    expect((await over([bug('CLAIM-1', 'In Dev')]).tracker.listDefects({})).teamsKnown).toBe(true);
    const without = over([bug('CLAIM-1', 'In Dev')], { owningTeamField: null });
    expect((await without.tracker.listDefects({})).teamsKnown).toBe(false);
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

test('a defect says which releases it was raised against: its affected versions and its fix versions, each once, from the one search that reads defects', async () => {
  const { jira, tracker } = over([
    bug('CLAIM-801', STAGE_TO_STATUS['in-build'], {
      versions: [{ name: '2026.11' }],
      fixVersions: [{ name: '2026.11' }, { name: '2026.12' }],
    }),
    bug('CLAIM-802', STAGE_TO_STATUS['in-build']),
    bug('CLAIM-803', STAGE_TO_STATUS['in-build'], {
      versions: 'not a list',
      fixVersions: [{ name: '' }, { id: '7' }],
    }),
  ]);
  const list = await tracker.listDefects({});
  const releases = Object.fromEntries(list.defects.map((one) => [one.key, one.releases ?? []]));
  expect(releases).toEqual({ 'CLAIM-801': ['2026.11', '2026.12'], 'CLAIM-802': [], 'CLAIM-803': [] });
  // The same one search, asking for two more fields: no request is added.
  expect(searches(jira)).toHaveLength(1);
});

describe('a defect with a deployment set is urgent too', () => {
  const DEPLOYMENT = 'customfield_20001';

  test('the setting names a field or a label, and needs one of them', () => {
    expect(config({ defects: { deployment: { field: DEPLOYMENT } } }).defects?.deployment).toEqual({
      field: DEPLOYMENT,
    });
    expect(config({ defects: { deployment: { label: 'deploy-now' } } }).defects?.deployment).toEqual({
      label: 'deploy-now',
    });
    expect(JiraTrackerConfigSchema.safeParse({ ...base, defects: { deployment: {} } }).success).toBe(false);
    // Left out, nothing about a deployment is read.
    expect(config().defects?.deployment).toBeUndefined();
  });

  test('a defect whose deployment field is filled is urgent whatever its priority; an empty one is not', async () => {
    const { tracker } = over(
      [
        bug('CLAIM-801', 'In Dev', { [DEPLOYMENT]: 'Release 4.2' }),
        bug('CLAIM-802', 'In Dev', { [DEPLOYMENT]: null }),
        bug('CLAIM-803', 'In Dev', { [DEPLOYMENT]: [] }),
        bug('CLAIM-804', 'In Dev', { [DEPLOYMENT]: { name: 'Release 4.2' } }),
      ],
      { defects: { deployment: { field: DEPLOYMENT } } },
    );
    const { defects } = await tracker.listDefects({});
    const urgent = Object.fromEntries(defects.map((defect) => [defect.key, defect.urgent]));
    expect(urgent).toEqual({ 'CLAIM-801': true, 'CLAIM-802': false, 'CLAIM-803': false, 'CLAIM-804': true });
  });

  test('a defect with the label is urgent, label names ignoring letter case; with no setting a label means nothing', async () => {
    const issues = [
      bug('CLAIM-811', 'In Dev', { labels: ['Deploy-Now'] }),
      bug('CLAIM-812', 'In Dev', { labels: ['other'] }),
    ];
    const set = over(issues, { defects: { deployment: { label: 'deploy-now' } } });
    const found = (await set.tracker.listDefects({})).defects;
    expect(Object.fromEntries(found.map((defect) => [defect.key, defect.urgent]))).toEqual({
      'CLAIM-811': true,
      'CLAIM-812': false,
    });
    const unset = over(issues);
    expect((await unset.tracker.listDefects({})).defects.every((defect) => !defect.urgent)).toBe(true);
  });

  test('the field is asked for with the defects, in the same search', async () => {
    const { jira, tracker } = over([bug('CLAIM-821', 'In Dev')], {
      defects: { deployment: { field: DEPLOYMENT, label: 'deploy-now' } },
    });
    await tracker.listDefects({});
    const asked = searches(jira).map((call) => JSON.stringify(call.body));
    expect(asked.join('\n')).toContain(DEPLOYMENT);
  });
});
