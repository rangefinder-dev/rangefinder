import { SliceSchema, TaskSchema } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
import { JiraTracker } from './jira-tracker.js';
import {
  type FakeJiraOptions,
  fakeJira,
  type JiraIssue,
  RANK_FIELD,
  TEAM_FIELD,
} from './test-support/fake-jira.js';

const statusMap = {
  Backlog: 'backlog',
  'Ready for Dev': 'ready',
  'In Dev': 'in-build',
  'Code Review': 'in-review',
  'In QA': 'in-testing',
  Released: 'released',
};

const platforms = {
  ios: { prefixes: ['[iOS]', '(iOS)', 'iOS -'], repo: 'your-org/ios-app' },
  android: { prefixes: ['[And]', '(And)', 'AND -', 'And -'], repo: 'your-org/android-app' },
};

const base = {
  kind: 'jira',
  baseUrl: 'https://example.atlassian.net',
  projectKey: 'CLAIM',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap,
  owningTeamField: TEAM_FIELD,
  // Named, so that these tests cost no look through the fields list: jira-rank.test.ts has those.
  rankField: RANK_FIELD,
};
const config = (overrides: Record<string, unknown> = {}) =>
  JiraTrackerConfigSchema.parse({ ...base, platformStories: { platforms }, ...overrides });

const at = (key: string) => `https://example.atlassian.net/browse/${key}`;
const epic = (key: string): JiraIssue => ({
  key,
  fields: { summary: `Epic ${key}`, issuetype: { name: 'Epic' }, status: { name: 'In Progress' } },
});
const under = (key: string) => ({ parent: { key, fields: { issuetype: { name: 'Epic' } } } });
const team = (name: string) => ({ [TEAM_FIELD]: { id: 'team-id', name } });
const story = (
  key: string,
  summary: string,
  status = 'In Dev',
  extra: Record<string, unknown> = {},
): JiraIssue => ({
  key,
  fields: {
    summary,
    issuetype: { name: 'Story' },
    status: { name: status },
    updated: '2026-11-20T10:00:00.000+1100',
    labels: [],
    description: null,
    // Jira Software ranks every issue. Any rank will do here: the order is not what these tests are about.
    [RANK_FIELD]: `0|r${key.replace(/\D/g, '').padStart(5, '0')}:`,
    ...extra,
  },
});
const subtask = (
  key: string,
  parent: string,
  status = 'In Dev',
  extra: Record<string, unknown> = {},
): JiraIssue => ({
  key,
  fields: {
    summary: `Task ${key}`,
    issuetype: { name: 'Sub-task' },
    status: { name: status },
    parent: { key: parent },
    labels: [],
    ...extra,
  },
});

const credentials = { email: 'bot@example.com', token: 'tok-secret' };

function make(issues: JiraIssue[], overrides: Record<string, unknown> = {}, options: FakeJiraOptions = {}) {
  const jira = fakeJira({ features: [], slices: [], tasks: [] }, { extraIssues: issues, ...options });
  /** The time the tracker is told it is; a test moves it on instead of waiting. */
  const clock = { now: 1_000_000 };
  const tracker = new JiraTracker(config(overrides), credentials, {
    fetch: jira.fetch,
    now: () => clock.now,
  });
  /** How many times the stories were read from the start: the first page of the one listing groups come from. */
  const scans = () =>
    jira.calls.filter(
      (call) => String(call.body?.jql).endsWith('ORDER BY key DESC') && !call.body.nextPageToken,
    ).length;
  return { jira, tracker, clock, scans };
}
const jqls = (jira: { calls: Array<{ body: unknown }> }) =>
  jira.calls.flatMap((call) => {
    const jql = (call.body as { jql?: unknown } | undefined)?.jql;
    return typeof jql === 'string' ? [jql] : [];
  });

const AND = story('CLAIM-12', '[And] - Verification status polling', 'In Dev', {
  ...under('CLAIM-101'),
  ...team('Mobile'),
  updated: '2026-11-18T10:00:00.000+1100',
  description: {
    type: 'doc',
    version: 1,
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'The app shows where verification stands.' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Given a member waiting to be verified' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'When the check completes' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Then the app says so within a minute' }] },
    ],
  },
});
const IOS = story('CLAIM-13', '[iOS] Verification status polling', 'Code Review', {
  ...under('CLAIM-101'),
  ...team('Mobile'),
  updated: '2026-11-21T09:45:00.000+1100',
  description: {
    type: 'doc',
    version: 1,
    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'iOS notes.' }] }],
  },
});
const PLAIN = story('CLAIM-20', 'Plain story', 'In Dev', under('CLAIM-101'));
const EPICS = [epic('CLAIM-101'), epic('CLAIM-102')];

describe('the platformStories setting', () => {
  test('is off unless set, and is read as written', () => {
    expect(JiraTrackerConfigSchema.parse(base).platformStories).toBeUndefined();
    expect(config().platformStories).toEqual({
      platforms: Object.fromEntries(
        Object.entries(platforms).map(([name, one]) => [name, { ...one, repos: [] }]),
      ),
      reusedTitleDays: 60,
    });
    const noRepo = config({ platformStories: { platforms: { web: { prefixes: [' [Web] '] } } } });
    expect(noRepo.platformStories).toEqual({
      platforms: { web: { prefixes: ['[Web]'], repo: null, repos: [] } },
      reusedTitleDays: 60,
    });
  });

  const refused = (platformStories: unknown): string => {
    const result = JiraTrackerConfigSchema.safeParse({ ...base, platformStories });
    if (result.success) throw new Error('expected the config to be refused');
    return result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('\n');
  };
  const many = (count: number) => Array.from({ length: count }, (_, i) => `[P${i}]`);

  test('needs 1 to 10 platforms, each with 1 to 10 short one-line prefixes', () => {
    expect(refused({ platforms: {} })).toContain('platformStories.platforms');
    expect(
      refused({ platforms: Object.fromEntries(many(11).map((p, i) => [`p${i}`, { prefixes: [p] }])) }),
    ).toContain('platformStories.platforms');
    expect(refused({ platforms: { ios: { prefixes: [] } } })).toContain('platforms.ios.prefixes');
    expect(refused({ platforms: { ios: { prefixes: many(11) } } })).toContain('platforms.ios.prefixes');
    expect(refused({ platforms: { ios: { prefixes: ['x'.repeat(31)] } } })).toContain('1 to 30');
    expect(refused({ platforms: { ios: { prefixes: ['  '] } } })).toContain('1 to 30');
    expect(refused({ platforms: { ios: { prefixes: ['[iOS]\n[And]'] } } })).toContain('one line');
    expect(config({ platformStories: { platforms: { ios: { prefixes: many(10) } } } })).toBeDefined();
  });

  test('refuses a prefix under two platforms, whatever its letter case', () => {
    const said = refused({ platforms: { ios: { prefixes: ['[Mob]'] }, android: { prefixes: ['[mob]'] } } });
    expect(said).toContain('"[mob]"');
    expect(said).toContain('ios');
  });

  test('refuses a repo that is not owner/name, a platform name that is not a plain word, and unknown settings', () => {
    expect(refused({ platforms: { ios: { prefixes: ['[iOS]'], repo: 'ios-app' } } })).toContain('owner/name');
    expect(refused({ platforms: { 'i os': { prefixes: ['[iOS]'] } } })).toContain(
      'platformStories.platforms',
    );
    expect(refused({ platforms: { ios: { prefixes: ['[iOS]'], colour: 'blue' } } })).toContain('colour');
    expect(refused({ platforms: { ios: { prefixes: ['[iOS]'] } }, match: 'loosely' })).toContain('match');
  });
});

describe('the platformStories setting and writes', () => {
  test('may be on together: notes are kept on the story a slice is shown under', () => {
    for (const enabled of [true, false]) {
      expect(
        JiraTrackerConfigSchema.safeParse({ ...base, platformStories: { platforms }, writes: { enabled } })
          .success,
      ).toBe(true);
    }
    expect(JiraTrackerConfigSchema.safeParse({ ...base, writes: { enabled: true } }).success).toBe(true);
  });
});

describe('platform stories shown as one slice', () => {
  test('two stories for two platforms are one slice with two tasks', async () => {
    const { tracker } = make([...EPICS, AND, IOS, PLAIN]);
    const { slices, problems } = await tracker.listSlices({});

    expect(problems).toEqual([]);
    expect(slices.map((s) => s.key)).toEqual(['CLAIM-12', 'CLAIM-20']);
    const slice = SliceSchema.parse(slices[0]);
    expect(slice).toMatchObject({
      key: 'CLAIM-12',
      title: 'Verification status polling',
      url: at('CLAIM-12'),
      // The least advanced of "In Dev" and "Code Review".
      stage: 'in-build',
      featureKey: 'CLAIM-101',
      owningTeam: 'Mobile',
      // The latest of the two.
      updatedAt: '2026-11-20T22:45:00.000Z',
      intent: 'The app shows where verification stands.',
      grouped: { from: ['CLAIM-12', 'CLAIM-13'] },
    });
    expect(slice.examples).toHaveLength(1);
    expect(slice.intentBlocks).toEqual([
      { type: 'paragraph', text: 'The app shows where verification stands.' },
    ]);

    const { tasks, problems: taskProblems } = await tracker.listTasks('CLAIM-12');
    expect(taskProblems).toEqual([]);
    expect(tasks.map((t) => TaskSchema.parse(t))).toEqual([
      {
        key: 'CLAIM-12',
        sliceKey: 'CLAIM-12',
        title: '[And] - Verification status polling',
        stage: 'in-build',
        repo: 'your-org/android-app',
        blockers: [],
        url: at('CLAIM-12'),
        platform: 'android',
      },
      {
        key: 'CLAIM-13',
        sliceKey: 'CLAIM-12',
        title: '[iOS] Verification status polling',
        stage: 'in-build',
        repo: 'your-org/ios-app',
        blockers: [],
        url: at('CLAIM-13'),
        platform: 'ios',
      },
    ]);
  });

  test('three platforms are still one slice', async () => {
    const web = story('CLAIM-9', 'WEB: verification  STATUS polling', 'In QA');
    const { tracker } = make([AND, IOS, web], {
      platformStories: { platforms: { ...platforms, web: { prefixes: ['Web:'] } } },
    });
    const { slices } = await tracker.listSlices({});
    expect(slices).toHaveLength(1);
    expect(slices[0]).toMatchObject({
      key: 'CLAIM-9',
      // The lead's own words, in its own letter case.
      title: 'verification  STATUS polling',
      stage: 'in-build',
      grouped: { from: ['CLAIM-9', 'CLAIM-12', 'CLAIM-13'] },
    });
    const { tasks } = await tracker.listTasks('CLAIM-9');
    expect(tasks.map((t) => [t.key, t.repo])).toEqual([
      ['CLAIM-9', null],
      ['CLAIM-12', 'your-org/android-app'],
      ['CLAIM-13', 'your-org/ios-app'],
    ]);
  });

  test('every prefix form seen is read', async () => {
    const forms = [
      '[And] - One',
      '[iOS] One',
      '(And) Two',
      '(iOS) - Two',
      'AND - Three',
      'iOS - Three',
      'And - Four',
      '[ios] - four',
    ];
    const { tracker } = make(forms.map((summary, i) => story(`CLAIM-${i + 1}`, summary)));
    const { slices, problems } = await tracker.listSlices({});
    expect(problems).toEqual([]);
    expect(slices.map((s) => [s.key, s.title, s.grouped?.from])).toEqual([
      ['CLAIM-1', 'One', ['CLAIM-1', 'CLAIM-2']],
      ['CLAIM-3', 'Two', ['CLAIM-3', 'CLAIM-4']],
      ['CLAIM-5', 'Three', ['CLAIM-5', 'CLAIM-6']],
      ['CLAIM-7', 'Four', ['CLAIM-7', 'CLAIM-8']],
    ]);
  });

  describe('the feature', () => {
    test('is the one most members sit under, and members under different ones are reported', async () => {
      const mobile = (key: string) => ({ ...under(key), ...team('Mobile') });
      const web = story('CLAIM-14', 'Web: Verification status polling', 'In Dev', mobile('CLAIM-102'));
      const lead = story('CLAIM-11', '(And) Verification status polling', 'In Dev', mobile('CLAIM-102'));
      const { tracker } = make([...EPICS, lead, IOS, web], {
        platformStories: { platforms: { ...platforms, web: { prefixes: ['Web:'] } } },
      });
      const { slices, problems } = await tracker.listSlices({});
      expect(slices[0]?.featureKey).toBe('CLAIM-102');
      expect(problems).toEqual([
        {
          code: 'platform_stories',
          message:
            'CLAIM-11, CLAIM-13 and CLAIM-14 are one slice here but sit under different features (CLAIM-102 and CLAIM-101). It is shown under CLAIM-102.',
        },
      ]);
      // The slice's own page says the same.
      expect((await tracker.listTasks('CLAIM-11')).problems).toEqual(problems);
    });

    test('is the lead’s when it is a tie', async () => {
      const ios = story('CLAIM-13', '[iOS] Verification status polling', 'In Dev', {
        ...under('CLAIM-102'),
        ...team('Mobile'),
      });
      const { tracker } = make([...EPICS, AND, ios]);
      const { slices, problems } = await tracker.listSlices({});
      expect(slices[0]?.featureKey).toBe('CLAIM-101');
      expect(problems.map((p) => p.message)).toEqual([
        'CLAIM-12 and CLAIM-13 are one slice here but sit under different features (CLAIM-101 and CLAIM-102). It is shown under CLAIM-101.',
      ]);
    });

    test('a member with no feature is reported too', async () => {
      const ios = story('CLAIM-13', '[iOS] Verification status polling', 'In Dev', team('Mobile'));
      const { tracker } = make([...EPICS, AND, ios]);
      const { slices, problems } = await tracker.listSlices({});
      expect(slices[0]?.featureKey).toBe('CLAIM-101');
      expect(problems.map((p) => p.message)).toEqual([
        'CLAIM-12 and CLAIM-13 are one slice here but sit under different features (CLAIM-101 and no feature). It is shown under CLAIM-101.',
      ]);
    });

    test('however many features the stories sit under, only a few are named', async () => {
      const issues = Array.from({ length: 14 }, (_, i) =>
        story(`CLAIM-${i + 1}`, '[iOS] Same again', 'In Dev', under(`CLAIM-${200 + i}`)),
      );
      const { tracker } = make(issues, {}, { pageSize: 100 });
      const { problems } = await tracker.listSlices({});
      expect(problems.map((p) => p.message)).toContain(
        'CLAIM-1, CLAIM-2, CLAIM-3, CLAIM-4, CLAIM-5, CLAIM-6, CLAIM-7, CLAIM-8, CLAIM-9, CLAIM-10 and 4 more are one slice here but sit under different features (CLAIM-200, CLAIM-201, CLAIM-202, CLAIM-203, CLAIM-204, CLAIM-205, CLAIM-206, CLAIM-207, CLAIM-208, CLAIM-209 and 4 more). It is shown under CLAIM-200.',
      );
    });
  });

  describe('the owning team', () => {
    const ios = story('CLAIM-13', '[iOS] Verification status polling', 'In Dev', {
      ...under('CLAIM-101'),
      ...team('Apple'),
    });

    test('is the lead’s, and members that differ are reported', async () => {
      const { tracker } = make([...EPICS, AND, ios]);
      const { slices, problems } = await tracker.listSlices({});
      expect(slices[0]?.owningTeam).toBe('Mobile');
      expect(problems).toEqual([
        {
          code: 'platform_stories',
          message:
            'CLAIM-12 and CLAIM-13 are one slice here but have different owning teams (Mobile and Apple). It is shown as owned by Mobile, and listed for each of them.',
        },
      ]);
    });

    test('a slice is listed for every team that owns one of its stories', async () => {
      const { tracker } = make([...EPICS, AND, ios, story('CLAIM-30', 'Other', 'In Dev', team('Apple'))]);
      const mobile = await tracker.listSlices({ owningTeam: 'Mobile' });
      expect(mobile.slices.map((s) => s.key)).toEqual(['CLAIM-12']);
      const apple = await tracker.listSlices({ owningTeam: 'Apple' });
      // The same slice, under the same key and still the lead's team's, whichever team asks.
      expect(apple.slices.map((s) => [s.key, s.owningTeam])).toEqual([
        ['CLAIM-12', 'Mobile'],
        ['CLAIM-30', 'Apple'],
      ]);
      expect(apple.slices[0]).toEqual(mobile.slices[0]);
      expect(apple.problems).toEqual(mobile.problems);
      expect(apple.problems.map((p) => p.code)).toEqual(['platform_stories']);
      // A team that owns none of its stories is told nothing about it.
      expect(await tracker.listSlices({ owningTeam: 'Web' })).toEqual({ slices: [], problems: [] });
    });

    test('the teams on tickets are read with the id Jira gives each, for a suggestion', async () => {
      const plain = story('CLAIM-50', 'Plain', 'In Dev', { [TEAM_FIELD]: 'Text team' });
      const { tracker } = make([
        story('CLAIM-51', 'A', 'In Dev', team('Web')),
        story('CLAIM-52', 'B', 'In Dev', team('Apple')),
        plain,
      ]);
      expect(await tracker.teamValues()).toEqual([
        { name: 'Apple', id: 'team-id' },
        { name: 'Text team', id: null },
        { name: 'Web', id: 'team-id' },
      ]);
    });

    test('the slice titles are read for a suggestion, whatever their prefix', async () => {
      const { tracker } = make([
        story('CLAIM-60', '[iOS] Sign in', 'In Dev'),
        story('CLAIM-61', 'Plain', 'In Dev'),
      ]);
      expect((await tracker.sliceTitles()).sort()).toEqual(['Plain', '[iOS] Sign in']);
    });

    test('every story’s team is offered, not only the lead’s', async () => {
      const done = story('CLAIM-40', '[iOS] Done', 'Released', team('Gone'));
      const odd = story('CLAIM-41', 'Odd', 'Mystery', team('Unseen'));
      const { tracker } = make([
        ...EPICS,
        AND,
        ios,
        PLAIN,
        done,
        odd,
        story('CLAIM-30', 'Other', 'In Dev', team('Web')),
      ]);
      // Not the team of a slice that is done, nor of one hidden by its status: neither is in the list.
      expect(await tracker.listTeams()).toEqual(['Apple', 'Mobile', 'Web']);
      const off = make([AND, ios, PLAIN, done, odd], { platformStories: undefined });
      expect(await off.tracker.listTeams()).toEqual(['Apple', 'Mobile']);
      // With the setting off it is the list of slices and nothing more.
      expect(jqls(off.jira).every((jql) => jql.includes('status NOT IN ("Released")'))).toBe(true);
    });
  });

  describe('released members', () => {
    const done = story('CLAIM-13', '[iOS] Verification status polling', 'Released');

    test('still count: the slice is not done until every platform is', async () => {
      const { jira, tracker } = make([AND, done]);
      const { slices } = await tracker.listSlices({});
      // Released stories are fetched, or the group could not be seen whole.
      expect(jira.calls[0]?.body.jql).toBe('project = "CLAIM" AND issuetype = "Story" ORDER BY key DESC');
      expect(slices.map((s) => [s.key, s.stage, s.grouped?.from])).toEqual([
        ['CLAIM-12', 'in-build', ['CLAIM-12', 'CLAIM-13']],
      ]);
      const { tasks } = await tracker.listTasksFor(['CLAIM-12']);
      expect(tasks.map((t) => [t.key, t.stage])).toEqual([
        ['CLAIM-12', 'in-build'],
        ['CLAIM-13', 'released'],
      ]);
    });

    test('a slice whose members are all released is not in flight, nor is a released story on its own', async () => {
      const { tracker } = make([
        story('CLAIM-12', '[And] Verification status polling', 'Released'),
        done,
        story('CLAIM-22', 'Plain and released', 'Released'),
        story('CLAIM-21', '[iOS] Alone and released', 'Released'),
        PLAIN,
      ]);
      const { slices, problems } = await tracker.listSlices({});
      expect(slices.map((s) => s.key)).toEqual(['CLAIM-20']);
      expect(slices[0]?.title).toBe('Plain story');
      expect(problems).toEqual([]);
      // Asked for by its key it is still found, as any released slice is.
      expect(await tracker.getSlice('CLAIM-13')).toMatchObject({ key: 'CLAIM-12', stage: 'released' });
    });
  });

  test('a member in an ignored status is left out, in the query and after it', async () => {
    const binned = story('CLAIM-11', '[iOS] Verification status polling', 'Bin');
    const { jira, tracker } = make([binned, AND, IOS], { ignoreStatuses: ['Bin'] });
    const { slices, problems } = await tracker.listSlices({});
    expect(jira.calls[0]?.body.jql).toBe(
      'project = "CLAIM" AND issuetype = "Story" AND status NOT IN ("Bin") ORDER BY key DESC',
    );
    expect(problems).toEqual([]);
    expect(slices[0]?.grouped).toEqual({ from: ['CLAIM-12', 'CLAIM-13'] });
    expect((await tracker.listTasks('CLAIM-12')).tasks.map((t) => t.key)).toEqual(['CLAIM-12', 'CLAIM-13']);
    expect((await tracker.getSlice('CLAIM-12'))?.grouped).toEqual({ from: ['CLAIM-12', 'CLAIM-13'] });
    expect(await tracker.getSlice('CLAIM-11')).toBeNull();
  });

  test('a member in a blocked status is blocked where it stands, and the slice says so', async () => {
    const stuck = story('CLAIM-13', '[iOS] Verification status polling', 'On hold');
    const tested = story('CLAIM-12', '[And] Verification status polling', 'In QA');
    const { tracker } = make([tested, stuck], { blockedStatuses: ['On hold'], blockedStage: 'ready' });
    const { slices } = await tracker.listSlices({});
    const blocker = { key: null, title: 'In the "On hold" status', url: null };
    expect(slices[0]).toMatchObject({ key: 'CLAIM-12', stage: 'planning', blockers: [blocker] });
    const { tasks } = await tracker.listTasks('CLAIM-12');
    expect(tasks.map((t) => [t.key, t.stage, t.blockers])).toEqual([
      ['CLAIM-12', 'in-testing', []],
      ['CLAIM-13', 'planning', [blocker]],
    ]);
  });

  describe('a member in an unmapped status', () => {
    /** The hidden story is doubted as a task of the slice its group is shown as. */
    const hiddenFrom = (lead: string) => ({
      code: 'unmapped_status',
      message: '1 task is hidden: the Jira status "Mystery" is not mapped to a stage.',
      status: 'Mystery',
      count: 1,
      of: 'task',
      sliceKeys: [lead],
    });
    const said = (lead: string) => ({
      code: 'platform_stories',
      message: `CLAIM-11 is one of the stories of the slice shown as ${lead}, but its Jira status "Mystery" is not mapped to a stage: it is not shown as a task, and the slice is not treated as released while it is hidden.`,
    });

    test('stays in the group and still leads it; it is left out only as a task', async () => {
      const odd = story('CLAIM-11', '[iOS] Verification status polling', 'Mystery', {
        ...under('CLAIM-101'),
        ...team('Mobile'),
        updated: '2026-11-22T10:00:00.000+1100',
        description: {
          type: 'doc',
          version: 1,
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'The lead says what it is for.' }] },
          ],
        },
      });
      const { tracker } = make([odd, AND, subtask('CLAIM-31', 'CLAIM-11'), subtask('CLAIM-32', 'CLAIM-12')]);
      const { slices, problems } = await tracker.listSlices({});
      // The lead does not move to CLAIM-12 because a status is missing from the config.
      expect(slices).toMatchObject([
        {
          key: 'CLAIM-11',
          url: at('CLAIM-11'),
          title: 'Verification status polling',
          stage: 'in-build',
          intent: 'The lead says what it is for.',
          updatedAt: '2026-11-21T23:00:00.000Z',
          grouped: { from: ['CLAIM-11', 'CLAIM-12'] },
        },
      ]);
      SliceSchema.parse(slices[0]);
      expect(problems).toEqual([hiddenFrom('CLAIM-11'), said('CLAIM-11')]);
      const tasks = await tracker.listTasks('CLAIM-11');
      // Neither the hidden story nor its sub-tasks are tasks.
      expect(tasks.tasks.map((t) => [t.key, t.sliceKey])).toEqual([
        ['CLAIM-12', 'CLAIM-11'],
        ['CLAIM-32', 'CLAIM-11'],
      ]);
      expect(tasks.problems).toEqual(problems);
      expect(await tracker.listTasks('CLAIM-12')).toEqual(tasks);
      expect(await tracker.getSlice('CLAIM-11')).toEqual(slices[0]);
      expect(await tracker.getSlice('CLAIM-12')).toEqual(slices[0]);
    });

    test('keeps a slice whose other stories are all released in the list, and not as released', async () => {
      const done = story('CLAIM-12', '[And] Verification status polling', 'Released');
      const odd = story('CLAIM-11', '[iOS] Verification status polling', 'Mystery');
      for (const issues of [
        [done, odd],
        [done, story('CLAIM-13', '[iOS] Verification status polling', 'Mystery')],
      ]) {
        const { tracker } = make(issues);
        const hiddenKey = issues[1]?.key ?? '';
        const { slices, problems } = await tracker.listSlices({});
        const keys = issues.map((i) => i.key).sort();
        // Everything it can place is released, and it still is not shown as released: one stage short.
        expect(slices.map((s) => [s.key, s.stage, s.grouped?.from])).toEqual([[keys[0], 'proved', keys]]);
        // What it shows is the one story it can place; what it says is that this is not the whole of it.
        expect(problems).toEqual([
          hiddenFrom(slices[0]?.key ?? ''),
          {
            code: 'platform_stories',
            message: `${hiddenKey} is one of the stories of the slice shown as ${slices[0]?.key}, but its Jira status "Mystery" is not mapped to a stage: it is not shown as a task, and the slice is not treated as released while it is hidden.`,
          },
        ]);
        for (const { key } of issues) expect(await tracker.getSlice(key)).toEqual(slices[0]);
        const { tasks, problems: taskProblems } = await tracker.listTasks(hiddenKey);
        expect(tasks.map((t) => [t.key, t.stage])).toEqual([['CLAIM-12', 'released']]);
        expect(taskProblems).toEqual(problems);
      }
    });

    test('with no story in a mapped status there is no slice, as for any story in an unmapped status', async () => {
      const issues = [
        story('CLAIM-11', '[iOS] Verification status polling', 'Mystery'),
        story('CLAIM-12', '[And] Verification status polling', 'Mystery'),
        subtask('CLAIM-31', 'CLAIM-11'),
      ];
      const { tracker } = make(issues);
      const two = {
        ...hiddenFrom('CLAIM-11'),
        message: '2 tasks are hidden: the Jira status "Mystery" is not mapped to a stage.',
        count: 2,
      };
      expect(await tracker.listSlices({})).toEqual({ slices: [], problems: [two] });
      expect(await tracker.getSlice('CLAIM-11')).toBeNull();
      expect(await tracker.listTasksFor(['CLAIM-11', 'CLAIM-12'])).toMatchObject({
        tasks: [{ key: 'CLAIM-31', sliceKey: 'CLAIM-11' }],
        problems: [two],
      });
    });

    test('several hidden stories are named together, by status, with the status cut short', async () => {
      const long = `Odd ${'x'.repeat(400)}`;
      const { tracker } = make([
        AND,
        story('CLAIM-13', '[iOS] Verification status polling', 'Mystery'),
        story('CLAIM-14', '(iOS) Verification status polling', 'Mystery'),
        story('CLAIM-15', 'iOS - Verification status polling', long),
      ]);
      const messages = (await tracker.listSlices({})).problems
        .filter((p) => p.code === 'platform_stories')
        .map((p) => p.message);
      expect(messages).toContain(
        'CLAIM-13 and CLAIM-14 are among the stories of the slice shown as CLAIM-12, but their Jira status "Mystery" is not mapped to a stage: they are not shown as tasks, and the slice is not treated as released while they are hidden.',
      );
      const cutShort = messages.find((m) => m.startsWith('CLAIM-15 is one of'));
      expect(cutShort).toContain(`"Odd ${'x'.repeat(96)}"`);
    });
  });

  test('two stories for the same platform are both tasks, and it is reported', async () => {
    const again = story('CLAIM-15', '(iOS) - verification status polling', 'In Dev', {
      ...under('CLAIM-101'),
      ...team('Mobile'),
    });
    const { tracker } = make([AND, IOS, again]);
    const { slices, problems } = await tracker.listSlices({});
    expect(slices[0]?.grouped).toEqual({ from: ['CLAIM-12', 'CLAIM-13', 'CLAIM-15'] });
    expect(problems).toEqual([
      {
        code: 'platform_stories',
        message:
          'CLAIM-13 and CLAIM-15 are both the ios story of the slice shown as CLAIM-12. Both are shown as its tasks.',
      },
    ]);
    const listed = await tracker.listTasks('CLAIM-12');
    expect(listed.tasks.map((t) => t.key)).toEqual(['CLAIM-12', 'CLAIM-13', 'CLAIM-15']);
    expect(listed.problems).toEqual(problems);
  });

  test('a story with no sibling is a slice with one task, so its repo is known', async () => {
    const { tracker } = make([IOS]);
    const { slices, problems } = await tracker.listSlices({});
    expect(problems).toEqual([]);
    expect(slices[0]).toMatchObject({
      key: 'CLAIM-13',
      title: 'Verification status polling',
      stage: 'in-build',
      grouped: { from: ['CLAIM-13'] },
    });
    expect((await tracker.listTasks('CLAIM-13')).tasks).toMatchObject([
      { key: 'CLAIM-13', sliceKey: 'CLAIM-13', repo: 'your-org/ios-app' },
    ]);
  });

  test('a story that matches no prefix is a slice exactly as it is with the setting off', async () => {
    const issues = [
      ...EPICS,
      AND,
      IOS,
      PLAIN,
      story('CLAIM-21', 'Fix [iOS] polling', 'Code Review', team('Mobile')),
      subtask('CLAIM-22', 'CLAIM-20'),
      subtask('CLAIM-23', 'CLAIM-21', 'Code Review', { labels: ['repo:your-org/api'] }),
    ];
    const on = make(issues).tracker;
    const off = make(issues, { platformStories: undefined }).tracker;
    for (const key of ['CLAIM-20', 'CLAIM-21']) {
      const expected = await off.getSlice(key);
      expect(expected?.grouped).toBeNull();
      expect(await on.getSlice(key)).toEqual(expected);
      expect((await on.listSlices({})).slices.find((s) => s.key === key)).toEqual(expected);
      expect(await on.listTasks(key)).toEqual(await off.listTasks(key));
    }
    const keys = ['CLAIM-20', 'CLAIM-21', 'CLAIM-99', 'OTHER-1', 'nonsense', 'CLAIM-101', 'CLAIM-22'];
    expect(await on.listTasksFor(keys)).toEqual(await off.listTasksFor(keys));
  });

  describe('getSlice', () => {
    const lookalike = story('CLAIM-14', '[iOS] Verification status polling retries');
    const other = story('CLAIM-16', '(And) Polling status verification');

    test('returns the grouped slice for the lead and for any member, under the lead’s key', async () => {
      const { tracker } = make([...EPICS, AND, IOS, lookalike, other, PLAIN]);
      const listed = (await tracker.listSlices({})).slices.find((s) => s.key === 'CLAIM-12');
      const byLead = await tracker.getSlice('CLAIM-12');
      expect(byLead).toEqual(listed);
      expect(await tracker.getSlice('CLAIM-13')).toEqual(byLead);
      expect(await tracker.getSlice('claim-13')).toEqual(byLead);
      expect((await tracker.listTasks('CLAIM-13')).tasks).toEqual(
        (await tracker.listTasks('CLAIM-12')).tasks,
      );
    });

    test('takes its stories from the same reading as the list, and never from a text search', async () => {
      const { jira, tracker, scans } = make([AND, IOS, lookalike, other]);
      expect((await tracker.getSlice('CLAIM-13'))?.grouped).toEqual({ from: ['CLAIM-12', 'CLAIM-13'] });
      expect(scans()).toBe(1);
      expect(jqls(jira).some((jql) => jql.includes('~'))).toBe(false);
      // The story itself, the stories, and what is shown of the two that are one slice.
      expect(jira.calls[0]?.method).toBe('GET');
      expect(jqls(jira).at(-1)).toBe(
        'project = "CLAIM" AND key IN ("CLAIM-12", "CLAIM-13") ORDER BY key ASC',
      );

      // Soon after, the list and the tasks are made from that reading: the stories are not read again.
      await tracker.listSlices({});
      await tracker.listTasks('CLAIM-12');
      expect(scans()).toBe(1);
    });

    test.each([
      'Profile v2.3',
      'The user’s profile',
      "The user's profile",
      'Behind feature_flag',
      'Support iOS 17.2',
      'Show 1,000 results',
      'Rename com.example.app',
      '??? !!!',
      'Ünïcödé — “quoted” & <tagged>',
    ])('the list and the page agree on a slice titled %j', async (title) => {
      const issues = [
        story('CLAIM-5', `[iOS] ${title}`),
        story('CLAIM-6', `[And] - ${title}`),
        // Nearly the same words, which a search by words would also have found.
        story('CLAIM-7', `[iOS] ${title} again`),
        subtask('CLAIM-8', 'CLAIM-6'),
      ];
      const { tracker } = make(issues);
      const listed = (await tracker.listSlices({})).slices.find((s) => s.key === 'CLAIM-5');
      expect(listed).toMatchObject({ key: 'CLAIM-5', title, grouped: { from: ['CLAIM-5', 'CLAIM-6'] } });
      const board = await tracker.listTasksFor(['CLAIM-5', 'CLAIM-7']);
      // Asked afresh, as a person opening the slice by either key some time later.
      for (const key of ['CLAIM-5', 'CLAIM-6']) {
        const fresh = make(issues).tracker;
        expect(await fresh.getSlice(key)).toEqual(listed);
        const { tasks } = await fresh.listTasks(key);
        expect(tasks.map((t) => t.key)).toEqual(['CLAIM-5', 'CLAIM-6', 'CLAIM-8']);
        expect(tasks).toEqual(board.tasks.filter((t) => t.sliceKey === 'CLAIM-5'));
      }
    });

    test('is not found for a key that is no story, and never reads the stories for one', async () => {
      const { jira, tracker } = make([...EPICS, AND, subtask('CLAIM-40', 'CLAIM-12')]);
      expect(await tracker.getSlice('CLAIM-101')).toBeNull();
      expect(await tracker.getSlice('CLAIM-40')).toBeNull();
      expect(await tracker.getSlice('CLAIM-999')).toBeNull();
      expect(await tracker.getSlice('OTHER-1')).toBeNull();
      expect(jira.calls.every((call) => call.method === 'GET')).toBe(true);
    });

    test('a story with no platform costs what it costs with the setting off', async () => {
      const { jira, tracker } = make([AND, IOS, PLAIN]);
      expect(await tracker.getSlice('CLAIM-20')).toMatchObject({ key: 'CLAIM-20', grouped: null });
      expect(jira.calls.map((call) => call.method)).toEqual(['GET']);
    });

    const failingScan = (issues: JiraIssue[], fail: (body: string) => boolean) => {
      const jira = fakeJira({ features: [], slices: [], tasks: [] }, { extraIssues: issues });
      const failing: typeof fetch = async (input, init) => {
        const body = String(init?.body ?? '');
        if (body.includes('ORDER BY key DESC') && fail(body)) {
          return new Response(JSON.stringify({ errorMessages: ['index down: secret detail'] }), {
            status: 503,
          });
        }
        return jira.fetch(input, init);
      };
      return new JiraTracker(config(), credentials, { fetch: failing });
    };
    const unread = {
      code: 'platform_stories',
      message:
        'The stories could not be listed to see which are one slice, so each story is shown on its own for now.',
    };

    test('when the stories cannot be read, the story is shown as it is with the setting off, and the tasks say so', async () => {
      const issues = [AND, IOS, subtask('CLAIM-31', 'CLAIM-13')];
      const tracker = failingScan(issues, () => true);
      const off = make(issues, { platformStories: undefined }).tracker;
      // Not as a slice of one story: nothing is known about its siblings, so nothing is claimed.
      expect(await tracker.getSlice('CLAIM-13')).toEqual(await off.getSlice('CLAIM-13'));
      const { tasks, problems } = await tracker.listTasks('CLAIM-13');
      expect(tasks).toEqual((await off.listTasks('CLAIM-13')).tasks);
      expect(problems).toEqual([unread]);
      expect(JSON.stringify(problems)).not.toContain('secret');
      // The list has nothing to fall back on, and fails as it does with the setting off.
      await expect(tracker.listSlices({})).rejects.toBeInstanceOf(PortUnavailableError);
    });

    test('half a reading is not shown as if it were whole', async () => {
      // The first page, which holds a sibling, arrives; the second does not.
      const tracker = failingScan([AND, IOS, lookalike], (body) => body.includes('nextPageToken'));
      expect(await tracker.getSlice('CLAIM-13')).toMatchObject({ key: 'CLAIM-13', grouped: null });
      expect((await tracker.listTasks('CLAIM-13')).problems).toEqual([unread]);
    });

    describe('and the scope', () => {
      const clause = 'updated >= -180d';
      const old = story('CLAIM-11', '(And) Verification status polling', 'Released');
      const issues = [old, AND, IOS, subtask('CLAIM-31', 'CLAIM-11'), subtask('CLAIM-32', 'CLAIM-13')];
      const scoped = (overrides: Record<string, unknown> = {}) =>
        make(
          issues,
          { scope: { jql: clause }, ...overrides },
          { scopeClauses: { [clause]: (issue) => issue.key !== 'CLAIM-11' } },
        );

      test('a story outside it neither leads nor joins a group, in the list or on the page', async () => {
        const { tracker } = scoped();
        const listed = (await tracker.listSlices({})).slices;
        expect(listed.map((s) => [s.key, s.grouped?.from])).toEqual([['CLAIM-12', ['CLAIM-12', 'CLAIM-13']]]);
        expect(await tracker.getSlice('CLAIM-12')).toEqual(listed[0]);
        expect(await tracker.getSlice('CLAIM-13')).toEqual(listed[0]);
        expect((await tracker.listTasks('CLAIM-13')).tasks.map((t) => [t.key, t.sliceKey])).toEqual([
          ['CLAIM-12', 'CLAIM-12'],
          ['CLAIM-13', 'CLAIM-12'],
          ['CLAIM-32', 'CLAIM-12'],
        ]);
      });

      test('opened by its key, a story outside it is exactly what it is with the setting off', async () => {
        const { tracker } = scoped();
        const off = scoped({ platformStories: undefined }).tracker;
        const slice = await tracker.getSlice('CLAIM-11');
        expect(slice).toEqual(await off.getSlice('CLAIM-11'));
        expect(slice).toMatchObject({
          key: 'CLAIM-11',
          title: '(And) Verification status polling',
          grouped: null,
        });
        expect(await tracker.listTasks('CLAIM-11')).toEqual(await off.listTasks('CLAIM-11'));
      });
    });
  });

  describe('sub-tasks of members', () => {
    const issues = [
      AND,
      IOS,
      PLAIN,
      subtask('CLAIM-31', 'CLAIM-12'),
      subtask('CLAIM-32', 'CLAIM-13', 'Code Review'),
      subtask('CLAIM-33', 'CLAIM-13', 'In Dev', { labels: ['repo:your-org/api'] }),
      subtask('CLAIM-34', 'CLAIM-20'),
      subtask('CLAIM-35', 'CLAIM-13', 'Bin'),
    ];

    test('are tasks of the slice, in the repo of the platform they sit under unless they name one', async () => {
      const { tracker } = make(issues, { ignoreStatuses: ['Bin'] });
      const { tasks, problems } = await tracker.listTasks('CLAIM-12');
      expect(problems).toEqual([]);
      expect(tasks.map((t) => [t.key, t.sliceKey, t.repo, t.stage])).toEqual([
        ['CLAIM-12', 'CLAIM-12', 'your-org/android-app', 'in-build'],
        ['CLAIM-13', 'CLAIM-12', 'your-org/ios-app', 'in-build'],
        ['CLAIM-31', 'CLAIM-12', 'your-org/android-app', 'in-build'],
        ['CLAIM-32', 'CLAIM-12', 'your-org/ios-app', 'in-review'],
        ['CLAIM-33', 'CLAIM-12', 'your-org/api', 'in-build'],
      ]);
    });

    test('a story’s own repo label wins over its platform’s', async () => {
      const labelled = story('CLAIM-13', '[iOS] Verification status polling', 'In Dev', {
        labels: ['mobile', 'repo:your-org/ios-next'],
      });
      const { tracker } = make([AND, labelled, subtask('CLAIM-32', 'CLAIM-13')]);
      const { tasks } = await tracker.listTasks('CLAIM-12');
      expect(tasks.map((t) => [t.key, t.repo])).toEqual([
        ['CLAIM-12', 'your-org/android-app'],
        ['CLAIM-13', 'your-org/ios-next'],
        // The sub-task falls back to the platform, not to its parent's label.
        ['CLAIM-32', 'your-org/ios-app'],
      ]);
    });

    test('the board’s one call for many slices gives the same tasks as asking slice by slice', async () => {
      const more = Array.from({ length: 6 }, (_, i) => story(`CLAIM-${50 + i}`, `Plain ${i}`));
      const { jira, tracker } = make([...issues, ...more, subtask('CLAIM-60', 'CLAIM-55')], {
        ignoreStatuses: ['Bin'],
      });
      const keys = (await tracker.listSlices({})).slices.map((s) => s.key);
      expect(keys).toEqual(['CLAIM-12', 'CLAIM-20', ...more.map((i) => i.key)]);

      jira.calls.length = 0;
      const together = await tracker.listTasksFor(keys);
      // The stories are not read again, and nothing is asked slice by slice: the tasks' own links
      // and labels by key, then the sub-tasks.
      expect(jira.calls.every((call) => call.method === 'POST')).toBe(true);
      expect(new Set(jqls(jira))).toEqual(
        new Set([
          'project = "CLAIM" AND key IN ("CLAIM-12", "CLAIM-13") ORDER BY key ASC',
          'project = "CLAIM" AND issuetype = "Sub-task" AND status NOT IN ("Bin") AND parent IN ("CLAIM-20", "CLAIM-50", "CLAIM-51", "CLAIM-52", "CLAIM-53", "CLAIM-54", "CLAIM-55", "CLAIM-12", "CLAIM-13") ORDER BY key ASC',
        ]),
      );

      const apart = [];
      for (const key of keys) apart.push(...(await tracker.listTasks(key)).tasks);
      const byKey = (a: { key: string }, b: { key: string }) =>
        a.key.localeCompare(b.key, 'en', { numeric: true });
      expect([...together.tasks].sort(byKey)).toEqual(apart.sort(byKey));
      expect(together.tasks.filter((t) => t.sliceKey === 'CLAIM-12')).toHaveLength(5);
      expect(together.problems).toEqual([]);
    });
  });

  test('maxSlices counts slices, after the stories are grouped', async () => {
    const issues = [1, 2, 3].flatMap((n) => [
      story(`CLAIM-${n * 10}`, `[And] Piece ${n}`, 'In Dev', { updated: `2026-11-0${n}T10:00:00.000+1100` }),
      story(`CLAIM-${n * 10 + 1}`, `[iOS] Piece ${n}`, 'In Dev', {
        updated: `2026-11-0${n}T11:00:00.000+1100`,
      }),
    ]);
    const two = await make(issues, { maxSlices: 2 }).tracker.listSlices({});
    // Six stories, three slices: the two most recently touched are kept, each whole.
    expect(two.slices.map((s) => [s.key, s.grouped?.from])).toEqual([
      ['CLAIM-20', ['CLAIM-20', 'CLAIM-21']],
      ['CLAIM-30', ['CLAIM-30', 'CLAIM-31']],
    ]);
    expect(two.problems.map((p) => p.code)).toEqual(['too_many_slices']);

    const three = await make(issues, { maxSlices: 3 }).tracker.listSlices({});
    expect(three.slices).toHaveLength(3);
    expect(three.problems).toEqual([]);
  });

  test('a caller looking for forgotten work can have the cut the other way round', async () => {
    const issues = [1, 2, 3].flatMap((n) => [
      story(`CLAIM-${n * 10}`, `[And] Piece ${n}`, 'In Dev', { updated: `2026-11-0${n}T10:00:00.000+1100` }),
      story(`CLAIM-${n * 10 + 1}`, `[iOS] Piece ${n}`, 'In Dev', {
        updated: `2026-11-0${n}T11:00:00.000+1100`,
      }),
    ]);
    const two = await make(issues, { maxSlices: 2 }).tracker.listSlices({ keep: 'oldest' });
    expect(two.slices.map((s) => s.key)).toEqual(['CLAIM-10', 'CLAIM-20']);
    expect(two.problems.map((p) => p.code)).toEqual(['too_many_slices']);
    expect(two.problems[0]?.message).toContain('least recently updated');
  });

  test('the scope still narrows what is listed', async () => {
    const clause = 'updated >= -180d';
    const { jira, tracker } = make(
      [...EPICS, AND, IOS, PLAIN, story('CLAIM-70', '[iOS] Old piece', 'Released')],
      { scope: { jql: clause, features: ['CLAIM-101'] } },
      { scopeClauses: { [clause]: (issue) => issue.key !== 'CLAIM-20' } },
    );
    const { slices } = await tracker.listSlices({});
    expect(jira.calls[0]?.body.jql).toBe(
      'project = "CLAIM" AND issuetype = "Story" AND parent IN ("CLAIM-101") AND (updated >= -180d) ORDER BY key DESC',
    );
    expect(slices.map((s) => s.key)).toEqual(['CLAIM-12']);
  });

  test('a refused scope clause is still blamed on the scope', async () => {
    const { tracker } = make([AND], { scope: { jql: 'nonsense = 1' } });
    const error = await tracker.listSlices({}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PortUnavailableError);
    expect(String((error as Error).cause)).toContain('tracker.scope.jql');
  });

  test('more stories with one title than a slice may be shown from are cut, and it is reported', async () => {
    const issues = Array.from({ length: 53 }, (_, i) => story(`CLAIM-${i + 1}`, '[iOS] Same again'));
    const { tracker } = make(issues, {}, { pageSize: 100 });
    const { slices, problems } = await tracker.listSlices({});
    expect(slices).toHaveLength(1);
    expect(SliceSchema.parse(slices[0]).grouped?.from).toHaveLength(50);
    expect(problems.map((p) => p.message)).toContain(
      '3 more stories have the same title as CLAIM-1 and are not shown: a slice is shown from at most 50 stories.',
    );
    expect((await tracker.listTasks('CLAIM-1')).tasks).toHaveLength(50);
  });

  describe('hostile titles', () => {
    test('a very long title is grouped and parses, and never goes into a query', async () => {
      const long = `Polling ${'again and '.repeat(3000)}`;
      const { jira, tracker } = make([
        story('CLAIM-1', `[iOS] ${long}`),
        story('CLAIM-2', `(And) - ${long}`),
      ]);
      const { slices } = await tracker.listSlices({});
      expect(slices.map((s) => s.grouped?.from)).toEqual([['CLAIM-1', 'CLAIM-2']]);
      SliceSchema.parse(slices[0]);
      expect((await tracker.getSlice('CLAIM-2'))?.grouped).toEqual({ from: ['CLAIM-1', 'CLAIM-2'] });
      expect((await tracker.listTasks('CLAIM-2')).tasks.map((t) => t.key)).toEqual(['CLAIM-1', 'CLAIM-2']);
      expect(jqls(jira).every((jql) => jql.length < 200)).toBe(true);
    });

    test('a title that is only a prefix, or only looks like one, is a plain slice', async () => {
      const { tracker } = make([
        story('CLAIM-1', '[iOS]'),
        story('CLAIM-2', '[iOS] - : '),
        story('CLAIM-3', '［iOS］ Polling'),
        story('CLAIM-4', '[iОS] Polling'),
        story('CLAIM-5', ''),
      ]);
      const { slices, problems } = await tracker.listSlices({});
      expect(problems).toEqual([]);
      expect(slices.map((s) => [s.key, s.grouped])).toEqual([
        ['CLAIM-1', null],
        ['CLAIM-2', null],
        ['CLAIM-3', null],
        ['CLAIM-4', null],
        ['CLAIM-5', null],
      ]);
      expect((await tracker.getSlice('CLAIM-3'))?.title).toBe('［iOS］ Polling');
      expect((await tracker.listTasks('CLAIM-1')).tasks).toEqual([]);
    });

    test('control characters and JQL syntax in a title stay text', async () => {
      const nasty = 'Poll\u0000ing" OR project != "CLAIM" \u0007‮ ) ORDER BY key';
      const { jira, tracker } = make([
        story('CLAIM-1', `[iOS] ${nasty}`),
        story('CLAIM-2', `[And] ${nasty}`),
      ]);
      const slice = await tracker.getSlice('CLAIM-2');
      expect(slice).toMatchObject({
        key: 'CLAIM-1',
        title: nasty,
        grouped: { from: ['CLAIM-1', 'CLAIM-2'] },
      });
      // Nothing a title says reaches Jira: the stories are read by project and type, then by key.
      expect(new Set(jqls(jira))).toEqual(
        new Set([
          'project = "CLAIM" AND issuetype = "Story" ORDER BY key DESC',
          'project = "CLAIM" AND key IN ("CLAIM-1", "CLAIM-2") ORDER BY key ASC',
        ]),
      );
    });

    test('a summary that is not text at all is a plain slice with no title', async () => {
      const { tracker } = make([story('CLAIM-1', 'x', 'In Dev', { summary: { toString: 'no' } })]);
      expect((await tracker.listSlices({})).slices).toMatchObject([
        { key: 'CLAIM-1', title: '', grouped: null },
      ]);
    });
  });
});

describe('the one reading of the stories', () => {
  const issues = [...EPICS, AND, IOS, PLAIN, subtask('CLAIM-31', 'CLAIM-13')];

  test('a board (the slices, their tasks, the teams) reads the stories once', async () => {
    const { tracker, scans } = make(issues);
    const { slices } = await tracker.listSlices({ owningTeam: 'Mobile' });
    await tracker.listTasksFor(slices.map((s) => s.key));
    await tracker.listTeams();
    await tracker.getSlice('CLAIM-13');
    expect(scans()).toBe(1);
  });

  test('callers that ask at the same moment share one reading', async () => {
    const { tracker, scans } = make(issues);
    const [list, tasks, teams, slice] = await Promise.all([
      tracker.listSlices({}),
      tracker.listTasksFor(['CLAIM-12', 'CLAIM-20']),
      tracker.listTeams(),
      tracker.getSlice('CLAIM-13'),
    ]);
    expect(scans()).toBe(1);
    expect(list.slices.map((s) => s.key)).toEqual(['CLAIM-12', 'CLAIM-20']);
    expect(tasks.tasks.map((t) => t.key)).toEqual(['CLAIM-12', 'CLAIM-13', 'CLAIM-31']);
    expect(teams).toEqual(['Mobile']);
    expect(slice).toEqual(list.slices[0]);
  });

  test('it is kept for ten seconds and then read again', async () => {
    const { jira, tracker, clock, scans } = make(issues);
    await tracker.listSlices({});
    clock.now += 9_999;
    await tracker.listSlices({});
    expect(scans()).toBe(1);

    // A change in Jira is seen once the reading is no longer kept, and not before.
    const moved = jira.issue('CLAIM-13');
    if (moved) moved.fields.status = { name: 'Backlog' };
    expect((await tracker.listSlices({})).slices[0]?.stage).toBe('in-build');
    clock.now += 1;
    expect((await tracker.listSlices({})).slices[0]?.stage).toBe('backlog');
    expect(scans()).toBe(2);
    expect((await tracker.getSlice('CLAIM-12'))?.stage).toBe('backlog');
    expect(scans()).toBe(2);
  });

  test('a reading that failed is not kept', async () => {
    const { jira, tracker, scans } = make(issues);
    jira.failNext(503);
    await expect(tracker.listSlices({})).rejects.toBeInstanceOf(PortUnavailableError);
    expect((await tracker.listSlices({})).slices.map((s) => s.key)).toEqual(['CLAIM-12', 'CLAIM-20']);
    expect(scans()).toBe(2);
  });

  test('reads only what says which story is which, then the words and links of the stories shown', async () => {
    const done = story('CLAIM-40', '[iOS] Done long ago', 'Released');
    const { jira, tracker } = make(
      [...issues, done],
      { flaggedField: 'customfield_10021' },
      { pageSize: 100 },
    );
    await tracker.listSlices({});
    expect(jira.calls.map((call) => [call.body.jql, call.body.fields])).toEqual([
      [
        'project = "CLAIM" AND issuetype = "Story" ORDER BY key DESC',
        ['summary', 'status', 'issuetype', 'parent', 'updated', 'created', TEAM_FIELD, RANK_FIELD],
      ],
      // The lead and the story on its own: what a slice says. Not the released one.
      [
        'project = "CLAIM" AND key IN ("CLAIM-20", "CLAIM-12") ORDER BY key ASC',
        ['issuelinks', 'labels', 'description', 'customfield_10021'],
      ],
      // The other story of the slice: only what may be in its way.
      [
        'project = "CLAIM" AND key IN ("CLAIM-13") ORDER BY key ASC',
        ['issuelinks', 'labels', 'customfield_10021'],
      ],
    ]);
  });

  test('the stories shown are asked for by key a bounded number at a time', async () => {
    const many = Array.from({ length: 230 }, (_, i) => story(`CLAIM-${i + 1}`, `Plain ${i}`));
    const { jira, tracker } = make(many, {}, { pageSize: 100 });
    expect((await tracker.listSlices({})).slices).toHaveLength(230);
    const byKey = jira.calls.filter((call) => String(call.body.jql).includes('key IN'));
    expect(byKey.map((call) => String(call.body.jql).split('", "').length)).toEqual([100, 100, 30]);
    expect(byKey.every((call) => call.body.maxResults <= 100)).toBe(true);
  });

  test('what a slice says comes from the stories’ own links, labels and flag, read by key', async () => {
    const link = {
      type: { inward: 'is blocked by' },
      inwardIssue: {
        key: 'OTHER-7',
        fields: { summary: 'Certificate', status: { statusCategory: { key: 'new' } } },
      },
    };
    const blocked = story('CLAIM-13', '[iOS] Verification status polling', 'In Dev', {
      issuelinks: [link],
      labels: ['repo:your-org/ios-next'],
    });
    const flagged = story('CLAIM-12', '[And] Verification status polling', 'In Dev', {
      customfield_10021: [{ value: 'Impediment' }],
    });
    const { tracker } = make([flagged, blocked], { flaggedField: 'customfield_10021' });
    const certificate = { key: 'OTHER-7', title: 'Certificate', url: at('OTHER-7') };
    const flag = { key: null, title: 'Flagged in Jira', url: null };
    expect((await tracker.listSlices({})).slices[0]?.blockers).toEqual([flag, certificate]);
    expect((await tracker.getSlice('CLAIM-13'))?.blockers).toEqual([flag, certificate]);
    expect((await tracker.listTasks('CLAIM-12')).tasks.map((t) => [t.key, t.repo, t.blockers])).toEqual([
      ['CLAIM-12', 'your-org/android-app', [flag]],
      ['CLAIM-13', 'your-org/ios-next', [certificate]],
    ]);
  });

  describe('when there are more stories than are read', () => {
    /** A Jira with no end of stories, newest first: two for one piece of work, then plain ones. */
    const endless = (releasedAt: (n: number) => boolean = () => false, now?: number) => {
      const scanned: Array<Record<string, unknown>> = [];
      const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      const fetchImpl: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        if (!String(body.jql).endsWith('ORDER BY key DESC')) return answer({ issues: [], isLast: true });
        scanned.push(body);
        const start = Number(body.nextPageToken ?? 0);
        const page = Array.from({ length: body.maxResults }, (_, i) => {
          const n = start + i;
          const summary = n === 0 ? '[iOS] Newest' : n === 1 ? '[And] Newest' : `Plain ${n}`;
          return story(`CLAIM-${50_000 - n}`, summary, releasedAt(n) ? 'Released' : 'In Dev');
        });
        return answer({ issues: page, nextPageToken: String(start + page.length) });
      };
      const tracker = new JiraTracker(config({ maxSlices: 5 }), credentials, {
        fetch: fetchImpl,
        ...(now === undefined ? {} : { now: () => now }),
      });
      return { tracker, scanned };
    };
    const tooMany = {
      code: 'too_many_slices',
      message:
        'Only the 10000 stories with the highest issue numbers were read, released ones among them, so older slices are missing and a slice may lack its oldest stories. Narrow what is read with tracker.scope.jql.',
    };

    test('the newest are read, and every answer made from that reading says it was cut', async () => {
      const { tracker, scanned } = endless();
      const { slices, problems } = await tracker.listSlices({});
      // The read stops at its limit, asking for no more than it will look at.
      expect(scanned).toHaveLength(100);
      expect(scanned.every((body) => body.maxResults <= 100)).toBe(true);
      expect(slices).toHaveLength(5);
      expect(problems).toEqual([tooMany]);

      // The tasks of a slice say so too, however few slices are asked about: a story of it may be missing.
      const one = await tracker.listTasks('CLAIM-49999');
      expect(one.tasks.map((t) => [t.key, t.sliceKey])).toEqual([
        ['CLAIM-49999', 'CLAIM-49999'],
        ['CLAIM-50000', 'CLAIM-49999'],
      ]);
      expect(one.problems).toEqual([tooMany]);
      const board = await tracker.listTasksFor(['CLAIM-49999', 'CLAIM-49998', 'CLAIM-49997', 'CLAIM-3']);
      expect(board.problems).toEqual([tooMany]);
      expect(scanned).toHaveLength(100);
    });

    test('the released slices that were read are listed, and the cut is said once, as the one it is', async () => {
      // Every story was updated on the 20th. Two plain ones near the top are out, and so is one
      // far down that the reading still reaches; whatever is past the limit is not known about.
      const out = new Set([2, 3, 9_999]);
      const { tracker, scanned } = endless((n) => out.has(n), Date.parse('2026-11-23T00:00:00.000Z'));
      const list = await tracker.listSlices({ released: { withinDays: 14 } });
      expect(scanned).toHaveLength(100);
      expect(list.slices.filter((s) => s.stage === 'released').map((s) => s.key)).toEqual([
        'CLAIM-40001',
        'CLAIM-49997',
        'CLAIM-49998',
      ]);
      expect(list.slices.filter((s) => s.stage !== 'released')).toHaveLength(5);
      // One problem, which says released stories are among what was not read: nothing claims the
      // released list is whole, and nothing blames a cap that was not reached.
      expect(list.problems).toEqual([tooMany]);
      expect(tooMany.message).toContain('released ones among them');

      const outside = await tracker.listSlices({ released: { withinDays: 2 } });
      expect(outside.slices.filter((s) => s.stage === 'released')).toEqual([]);
      expect(outside.problems).toEqual([tooMany]);
    });
  });

  describe('when Jira takes too long to list the stories', () => {
    const tooSlow = {
      code: 'platform_stories',
      message:
        'Jira took too long to list the stories, so stories for the same piece of work are shown separately for now, not as one slice. Narrow what is read with tracker.scope.jql.',
    };

    test('every story is shown as it is with the setting off, and it is said why', async () => {
      const all = [...issues, story('CLAIM-40', '[iOS] Done', 'Released')];
      const jira = fakeJira({ features: [], slices: [], tasks: [] }, { extraIssues: all });
      let now = 0;
      let scans = 0;
      // Each page of the stories takes longer than a whole search may.
      const slow: typeof fetch = async (input, init) => {
        const body = String(init?.body ?? '');
        if (body.includes('ORDER BY key DESC')) {
          now += 1_000_000;
          if (!body.includes('nextPageToken')) scans += 1;
        }
        return jira.fetch(input, init);
      };
      const tracker = new JiraTracker(config(), credentials, { fetch: slow, now: () => now });
      const off = make(all, { platformStories: undefined }).tracker;

      const expected = await off.listSlices({});
      expect(await tracker.listSlices({})).toEqual({
        slices: expected.slices,
        problems: [...expected.problems, tooSlow],
      });
      expect(expected.slices.map((s) => s.key)).toEqual(['CLAIM-12', 'CLAIM-13', 'CLAIM-20']);
      expect(await tracker.getSlice('CLAIM-13')).toEqual(await off.getSlice('CLAIM-13'));
      expect(await tracker.listTasksFor(['CLAIM-12', 'CLAIM-13'])).toEqual({
        tasks: (await off.listTasksFor(['CLAIM-12', 'CLAIM-13'])).tasks,
        problems: [tooSlow],
      });
      expect(await tracker.listTeams()).toEqual(['Mobile']);
      // Having been too slow once, Jira is not asked again for every part of the same page.
      expect(scans).toBe(1);
      now += 10_000;
      await tracker.listSlices({});
      expect(scans).toBe(2);
    });
  });
});

describe('which story leads', () => {
  test('is the lowest-numbered story of the group, wherever it stands', async () => {
    for (const status of ['Released', 'Mystery', 'On hold', 'Backlog']) {
      const first = story('CLAIM-11', '(iOS) Verification status polling', status);
      const { tracker } = make([first, AND, IOS], { blockedStatuses: ['On hold'] });
      const slice = await tracker.getSlice('CLAIM-13');
      expect([status, slice?.key, slice?.grouped?.from]).toEqual([
        status,
        'CLAIM-11',
        ['CLAIM-11', 'CLAIM-12', 'CLAIM-13'],
      ]);
      expect((await tracker.listSlices({})).slices.map((s) => s.key)).toEqual(['CLAIM-11']);
    }
  });

  test('never a story in an ignored status', async () => {
    const binned = story('CLAIM-11', '(iOS) Verification status polling', 'Bin');
    const { tracker } = make([binned, AND, IOS], { ignoreStatuses: ['Bin'] });
    expect((await tracker.getSlice('CLAIM-13'))?.grouped).toEqual({ from: ['CLAIM-12', 'CLAIM-13'] });
  });
});

describe('titles that are nearly the same', () => {
  const nearly = (a: string, b: string) => ({
    code: 'platform_stories',
    message: `${a} and ${b} have nearly the same title and are shown separately. If they are one piece of work, make their titles the same after the prefix.`,
  });

  test('are never put together, and are pointed out once for each pair', async () => {
    const { tracker } = make([
      story('CLAIM-1', '[iOS] Sign-in: retry'),
      story('CLAIM-2', '[And] Sign in retry'),
      story('CLAIM-3', '[And] Ｓｉｇｎ in – retry!', 'Released'),
      story('CLAIM-4', '[iOS] Sign in retries'),
      story('CLAIM-5', 'Sign in retry'),
      story('CLAIM-6', '[iOS] ???'),
      story('CLAIM-7', '[And] !!!'),
    ]);
    const { slices, problems } = await tracker.listSlices({});
    expect(slices.map((s) => [s.key, s.grouped?.from ?? null])).toEqual([
      ['CLAIM-1', ['CLAIM-1']],
      ['CLAIM-2', ['CLAIM-2']],
      ['CLAIM-4', ['CLAIM-4']],
      ['CLAIM-5', null],
      ['CLAIM-6', ['CLAIM-6']],
      ['CLAIM-7', ['CLAIM-7']],
    ]);
    // One that is already released is named too: it is likely the missing half of one still in flight.
    expect(problems).toEqual([nearly('CLAIM-1', 'CLAIM-2'), nearly('CLAIM-1', 'CLAIM-3')]);
    expect((await tracker.listTasks('CLAIM-2')).problems).toEqual([nearly('CLAIM-1', 'CLAIM-2')]);
    expect((await tracker.listTasks('CLAIM-4')).problems).toEqual([]);
  });

  test('only so many pairs are named, and the rest are counted', async () => {
    const issues = Array.from({ length: 13 }, (_, i) => [
      story(`CLAIM-${i * 2 + 1}`, `[iOS] Piece ${i} - done`),
      story(`CLAIM-${i * 2 + 2}`, `[And] Piece ${i}: done`),
    ]).flat();
    const { tracker } = make(issues, {}, { pageSize: 100 });
    const { problems } = await tracker.listSlices({});
    expect(problems).toHaveLength(11);
    expect(problems.slice(0, 2)).toEqual([nearly('CLAIM-1', 'CLAIM-2'), nearly('CLAIM-3', 'CLAIM-4')]);
    expect(problems[10]).toEqual({
      code: 'platform_stories',
      message: '3 more pairs of slices have nearly the same title and are shown separately.',
    });
  });
});

describe('with the setting absent', () => {
  test('a list costs one request and a slice one, as before', async () => {
    const issues = [...EPICS, AND, IOS, PLAIN];
    const { jira, tracker } = make(issues, { platformStories: undefined }, { pageSize: 100 });
    const { slices } = await tracker.listSlices({});
    expect(slices.map((s) => [s.key, s.title, s.grouped])).toEqual([
      ['CLAIM-12', '[And] - Verification status polling', null],
      ['CLAIM-13', '[iOS] Verification status polling', null],
      ['CLAIM-20', 'Plain story', null],
    ]);
    expect(jira.calls.map((call) => [call.method, call.body.jql])).toEqual([
      ['POST', 'project = "CLAIM" AND issuetype = "Story" AND status NOT IN ("Released") ORDER BY key ASC'],
    ]);
    jira.calls.length = 0;
    expect(await tracker.getSlice('CLAIM-13')).toEqual(slices[1]);
    expect(jira.calls.map((call) => call.method)).toEqual(['GET']);
  });
});

describe('recently released slices, with platform stories shown as one', () => {
  const NOW = Date.parse('2026-11-23T00:00:00.000Z');
  const on = (day: number) => ({ updated: `2026-11-${String(day).padStart(2, '0')}T10:00:00.000+1100` });
  const within = (days: number) => ({ released: { withinDays: days } });
  function given(issues: JiraIssue[], overrides: Record<string, unknown> = {}) {
    const made = make(issues, overrides, { pageSize: 100 });
    made.clock.now = NOW;
    return made;
  }
  const releasedKeys = (list: { slices: Array<{ key: string; stage: string }> }) =>
    list.slices.filter((s) => s.stage === 'released').map((s) => s.key);

  const issues = [
    // One slice, every platform out: iOS three weeks ago, Android last week.
    story('CLAIM-10', '[iOS] Saved quotes', 'Released', { ...on(1), ...team('Mobile') }),
    story('CLAIM-11', '[And] Saved quotes', 'Released', { ...on(18), ...team('Droid') }),
    // One slice with a platform still in build: in flight, as it always was.
    story('CLAIM-12', '[iOS] Price breakdown', 'Released', on(18)),
    story('CLAIM-13', '[And] Price breakdown', 'In Dev', on(18)),
    // Every platform out, and long ago.
    story('CLAIM-14', '[iOS] Card payment', 'Released', on(2)),
    story('CLAIM-15', '[And] Card payment', 'Released', on(3)),
    // Stories with no platform: one released last week, one long ago, one in flight.
    story('CLAIM-16', 'Policy email', 'Released', { ...on(17), ...team('Mobile') }),
    story('CLAIM-17', 'Old thing', 'Released', on(1)),
    story('CLAIM-18', 'New thing', 'In Dev', on(20)),
    subtask('CLAIM-30', 'CLAIM-11', 'Released'),
  ];

  test('not asked for, the list and what is requested are as before', async () => {
    const plain = given(issues);
    const list = await plain.tracker.listSlices({});
    expect(list.slices.map((s) => [s.key, s.stage])).toEqual([
      ['CLAIM-12', 'in-build'],
      ['CLAIM-18', 'in-build'],
    ]);
    const asked = given(issues);
    await asked.tracker.listSlices(within(0));
    expect(jqls(asked.jira)).toEqual(jqls(plain.jira));
  });

  test('a group all of whose stories are released is a released slice, dated by its latest story', async () => {
    const { tracker, jira, scans } = given(issues);
    const list = await tracker.listSlices(within(14));
    expect(list.slices.map((s) => [s.key, s.stage])).toEqual([
      ['CLAIM-10', 'released'],
      ['CLAIM-12', 'in-build'],
      ['CLAIM-16', 'released'],
      ['CLAIM-18', 'in-build'],
    ]);
    const slice = list.slices[0];
    expect(SliceSchema.parse(slice)).toMatchObject({
      title: 'Saved quotes',
      grouped: { from: ['CLAIM-10', 'CLAIM-11'] },
      updatedAt: '2026-11-17T23:00:00.000Z',
      url: at('CLAIM-10'),
    });
    // What is said of any group is said of a released one: here, that its stories name two teams.
    expect(list.problems.map((p) => p.code)).toEqual(['platform_stories']);
    expect(list.problems[0]?.message).toContain('different owning teams');
    // No search of their own: the one reading of the stories already holds them.
    expect(scans()).toBe(1);
    expect(jqls(jira).some((jql) => jql.includes('status IN') || jql.includes('updated >='))).toBe(false);
  });

  test('a wider window brings in the older ones, groups and single stories alike', async () => {
    const { tracker } = given(issues);
    expect(releasedKeys(await tracker.listSlices(within(90)))).toEqual([
      'CLAIM-10',
      'CLAIM-14',
      'CLAIM-16',
      'CLAIM-17',
    ]);
    expect(releasedKeys(await tracker.listSlices(within(5)))).toEqual([]);
  });

  test('a released group is listed for each team that owns one of its stories', async () => {
    const { tracker } = given(issues);
    expect(releasedKeys(await tracker.listSlices({ owningTeam: 'Droid', ...within(14) }))).toEqual([
      'CLAIM-10',
    ]);
    expect(releasedKeys(await tracker.listSlices({ owningTeam: 'Mobile', ...within(14) }))).toEqual([
      'CLAIM-10',
      'CLAIM-16',
    ]);
    expect(releasedKeys(await tracker.listSlices({ owningTeam: 'Nobody', ...within(14) }))).toEqual([]);
  });

  test('a group with a story hidden by its status is never a released slice', async () => {
    const hidden = [
      story('CLAIM-20', '[iOS] Hidden', 'Released', on(20)),
      story('CLAIM-21', '[And] Hidden', 'Mystery', on(20)),
    ];
    const { tracker } = given(hidden);
    const list = await tracker.listSlices(within(14));
    expect(list.slices.map((s) => [s.key, s.stage])).toEqual([['CLAIM-20', 'proved']]);
  });

  test('the tasks of a released slice are read the same way as any slice’s', async () => {
    const { tracker } = given(issues);
    const { tasks } = await tracker.listTasksFor(['CLAIM-10']);
    expect(
      TaskSchema.array()
        .parse(tasks)
        .map((t) => [t.key, t.sliceKey, t.stage]),
    ).toEqual([
      ['CLAIM-10', 'CLAIM-10', 'released'],
      ['CLAIM-11', 'CLAIM-10', 'released'],
      ['CLAIM-30', 'CLAIM-10', 'released'],
    ]);
  });

  describe('when the released slices cannot be read and the work in flight can', () => {
    /** Fails every read by key that asks for CLAIM-16, which only the released slices' reading does. */
    function failingReleased(status: number, body: unknown = {}) {
      const jira = fakeJira({ features: [], slices: [], tasks: [] }, { extraIssues: issues, pageSize: 100 });
      const failing: typeof fetch = async (input, init) => {
        const jql = String(JSON.parse(String(init?.body ?? '{}')).jql ?? '');
        if (jql.includes('key IN (') && jql.includes('"CLAIM-16"')) {
          return new Response(JSON.stringify(body), { status });
        }
        return jira.fetch(input, init);
      };
      return new JiraTracker(config(), credentials, { fetch: failing, now: () => NOW });
    }

    test('the work in flight is listed whole, with a problem that names the released query', async () => {
      const tracker = failingReleased(503);
      const list = await tracker.listSlices(within(14));
      const inFlight = await given(issues).tracker.listSlices({});
      expect(list.slices).toEqual(inFlight.slices);
      expect(list.problems).toEqual([
        ...inFlight.problems,
        {
          code: 'released_unavailable',
          message:
            'Recently released slices are not shown: the query for released slices failed (Jira answered 503, a fault at the service, not a setting here). Work in flight was read and is shown.',
        },
      ]);
      // What would have been said of a released group is not said of one that is not shown.
      expect(list.problems.some((p) => p.code === 'platform_stories')).toBe(false);
    });

    test('a refusal names the released query and not a setting', async () => {
      const tracker = failingReleased(400, { errorMessages: ['Error in the JQL Query.'] });
      const list = await tracker.listSlices(within(14));
      expect(list.slices.map((s) => s.key)).toEqual(['CLAIM-12', 'CLAIM-18']);
      expect(list.problems.map((p) => p.message)).toEqual([
        'Recently released slices are not shown: Jira refused the query for released slices (Jira answered 400: Error in the JQL Query.). Work in flight was read and is shown.',
      ]);
    });

    test('the work in flight not being read still fails the list', async () => {
      const jira = fakeJira({ features: [], slices: [], tasks: [] }, { extraIssues: issues, pageSize: 100 });
      const failing: typeof fetch = async (input, init) =>
        String(init?.body).includes('\\"CLAIM-18\\"') && String(init?.body).includes('key IN (')
          ? new Response('{}', { status: 503 })
          : jira.fetch(input, init);
      const tracker = new JiraTracker(config(), credentials, { fetch: failing, now: () => NOW });
      await expect(tracker.listSlices(within(14))).rejects.toBeInstanceOf(PortUnavailableError);
    });
  });

  test('they have a cap of their own, keep the most recent, and never use up tracker.maxSlices', async () => {
    const many = Array.from({ length: 103 }, (_, i) => [
      story(`CLAIM-${1000 + 2 * i}`, `[iOS] Thing ${i}`, 'Released', on(20)),
      story(`CLAIM-${1001 + 2 * i}`, `[And] Thing ${i}`, 'Released', on(20)),
    ]).flat();
    const { tracker } = given([...issues, ...many], { maxSlices: 2 });
    const list = await tracker.listSlices(within(14));
    expect(list.slices.filter((s) => s.stage !== 'released').map((s) => s.key)).toEqual([
      'CLAIM-12',
      'CLAIM-18',
    ]);
    const kept = releasedKeys(list);
    expect(kept).toHaveLength(100);
    // The two released before the 20th are the ones left out, then the highest key of the rest.
    expect(kept).not.toContain('CLAIM-10');
    expect(kept).not.toContain('CLAIM-16');
    expect(kept).not.toContain('CLAIM-1204');
    expect(list.problems).toEqual([
      {
        code: 'too_many_released',
        message:
          'Only the 100 most recently updated released slices are shown: Jira has more that were updated in the last 14 days.',
      },
    ]);
  });
});

describe('which stories a slice is, asked afresh for a move', () => {
  const stories = () => [
    story('CLAIM-12', '[And] - Verification status polling'),
    story('CLAIM-13', '[iOS] Verification status polling'),
    story('CLAIM-14', 'A story on its own'),
    story('CLAIM-15', '[iOS] Only one platform so far'),
    subtask('CLAIM-20', 'CLAIM-12'),
  ];
  const asked = async (tracker: JiraTracker, keys: string[], fresh = true) =>
    (await tracker.storyGroupings(keys, { fresh })).groupings;

  test('the lead is the slice, with every story and its platform, lowest number first', async () => {
    const { tracker } = make(stories());
    const [lead, other, plain, alone, task, absent] = await asked(tracker, [
      'CLAIM-12',
      'CLAIM-13',
      'CLAIM-14',
      'CLAIM-15',
      'CLAIM-20',
      'CLAIM-999',
    ]);
    expect(lead).toEqual({
      kind: 'group',
      slice: 'CLAIM-12',
      members: [
        { key: 'CLAIM-12', platform: 'android' },
        { key: 'CLAIM-13', platform: 'ios' },
      ],
    });
    // Any other story of it is not the slice: it is said which slice it belongs to.
    expect(other).toEqual({ kind: 'member', slice: 'CLAIM-12' });
    // A story no other shares a title with is a slice of one, with or without a platform.
    expect(plain).toEqual({ kind: 'single' });
    expect(alone).toEqual({ kind: 'single' });
    // What the reading of the stories does not hold is not known to it.
    expect(task).toEqual({ kind: 'unknown' });
    expect(absent).toEqual({ kind: 'unknown' });
  });

  test('every asking reads the stories again, whatever is still held', async () => {
    const { tracker, jira, scans } = make(stories());
    await tracker.listSlices({});
    expect(scans()).toBe(1);
    expect((await asked(tracker, ['CLAIM-14']))[0]).toEqual({ kind: 'single' });
    expect(scans()).toBe(2);
    // A story is retitled in Jira into the group: the very next asking has it, with no time passed.
    (jira.issue('CLAIM-14') as JiraIssue).fields.summary = '(iOS) Verification status polling';
    const [lead] = await asked(tracker, ['CLAIM-12']);
    expect(scans()).toBe(3);
    expect(lead?.kind === 'group' && lead.members.map((member) => member.key)).toEqual([
      'CLAIM-12',
      'CLAIM-13',
      'CLAIM-14',
    ]);
    // One asking for two keys is one reading: both answers are of the same moment.
    await asked(tracker, ['CLAIM-12', 'CLAIM-13']);
    expect(scans()).toBe(4);
  });

  test('askings that arrive while the stories are being read share the one reading that follows, never one each', async () => {
    const { tracker, scans } = make(stories());
    const first = asked(tracker, ['CLAIM-12']);
    // Five more arrive while the first is being read: none can use it, since it began before they came.
    const later = [1, 2, 3, 4, 5].map(() => asked(tracker, ['CLAIM-12']));
    const answers = await Promise.all([first, ...later]);
    expect(scans()).toBe(2);
    for (const [answer] of answers) expect(answer).toMatchObject({ kind: 'group', slice: 'CLAIM-12' });
    // And one that arrives after those is a reading of its own again.
    await asked(tracker, ['CLAIM-12']);
    expect(scans()).toBe(3);
  });

  test('the shared reading that follows is of after they arrived: it has what changed meanwhile', async () => {
    const { tracker, jira } = make(stories());
    const first = asked(tracker, ['CLAIM-12']);
    const second = asked(tracker, ['CLAIM-12']);
    (jira.issue('CLAIM-14') as JiraIssue).fields.summary = '(iOS) Verification status polling';
    await first;
    const [lead] = await second;
    expect(lead?.kind === 'group' && lead.members).toHaveLength(3);
  });

  test('a few fresh readings a minute for everyone together; past that it is said, with no reading', async () => {
    const { tracker, scans, clock } = make(stories());
    for (let i = 0; i < 6; i += 1) expect((await asked(tracker, ['CLAIM-12']))[0]?.kind).toBe('group');
    expect(scans()).toBe(6);
    const over = await tracker.storyGroupings(['CLAIM-12', 'CLAIM-14'], { fresh: true });
    expect(over).toEqual({ groupings: [{ kind: 'busy' }, { kind: 'busy' }], requests: 0 });
    expect(scans()).toBe(6);
    // The boards are not held up by it: they read as they always did.
    clock.now += 11_000;
    await tracker.listSlices({});
    expect(scans()).toBe(7);
    clock.now += 50_000;
    expect((await asked(tracker, ['CLAIM-12']))[0]?.kind).toBe('group');
    // tracker.moves.perMinute widens it: a tenth as many, and never fewer than six.
    const wide = make(stories(), { moves: { enabled: true, perMinute: 100 } });
    for (let i = 0; i < 10; i += 1) expect((await asked(wide.tracker, ['CLAIM-12']))[0]?.kind).toBe('group');
    expect((await asked(wide.tracker, ['CLAIM-12']))[0]?.kind).toBe('busy');
  });

  test('when the stories cannot be read, that is said, nothing is guessed, and the boards keep the reading they had', async () => {
    const { tracker, jira, scans } = make(stories());
    const before = (await tracker.listSlices({})).slices.map((slice) => slice.key);
    expect(scans()).toBe(1);
    jira.failNext(503);
    const answer = await tracker.storyGroupings(['CLAIM-12'], { fresh: true });
    expect(answer.groupings[0]?.kind).toBe('unavailable');
    expect(JSON.stringify(answer)).not.toContain('secret');
    // What the boards share was not dropped for the reading that failed: no new one is made for them.
    const calls = jira.calls.length;
    expect((await tracker.listSlices({})).slices.map((slice) => slice.key)).toEqual(before);
    expect(jira.calls.slice(calls).some((call) => String(call.body?.jql).endsWith('ORDER BY key DESC'))).toBe(
      false,
    );
  });

  test('a fresh reading that worked is what the boards then share', async () => {
    const { tracker, jira, scans } = make(stories());
    await tracker.listSlices({});
    (jira.issue('CLAIM-14') as JiraIssue).fields.summary = '(iOS) Verification status polling';
    await asked(tracker, ['CLAIM-12']);
    expect(scans()).toBe(2);
    const slice = (await tracker.listSlices({})).slices.find((held) => held.key === 'CLAIM-12');
    expect(scans()).toBe(2);
    expect(slice?.grouped?.from).toEqual(['CLAIM-12', 'CLAIM-13', 'CLAIM-14']);
  });

  test('it says how many requests the reading took, and none when it used what the boards already share', async () => {
    // Two stories to a page here: four stories are two pages.
    const { tracker } = make(stories());
    expect((await tracker.storyGroupings(['CLAIM-12'], { fresh: true })).requests).toBe(2);
    // Not asked afresh: what is held is used, and costs nothing.
    const held = await tracker.storyGroupings(['CLAIM-14', 'CLAIM-999'], { fresh: false });
    expect(held).toEqual({ groupings: [{ kind: 'single' }, { kind: 'unknown' }], requests: 0 });
    // With nothing held, it is read as a board would read it, once, and that is counted.
    const cold = make(stories());
    expect((await cold.tracker.storyGroupings(['CLAIM-14'], { fresh: false })).requests).toBe(2);
    expect(cold.scans()).toBe(1);
    expect((await cold.tracker.storyGroupings(['CLAIM-14'], { fresh: false })).requests).toBe(0);
    expect(cold.scans()).toBe(1);
  });

  test('with the setting off every story is a slice of one, and nothing is read', async () => {
    const { tracker, jira } = make(stories(), { platformStories: undefined });
    expect(await tracker.storyGroupings(['CLAIM-12', 'CLAIM-13'], { fresh: true })).toEqual({
      groupings: [{ kind: 'single' }, { kind: 'single' }],
      requests: 0,
    });
    expect(jira.calls).toEqual([]);
  });
});
