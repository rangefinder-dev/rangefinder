import { SliceSchema, TaskSchema } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
import { JiraTracker } from './jira-tracker.js';
import { searchWords } from './platform-stories.js';
import { type FakeJiraOptions, fakeJira, type JiraIssue, TEAM_FIELD } from './test-support/fake-jira.js';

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

function make(issues: JiraIssue[], overrides: Record<string, unknown> = {}, options: FakeJiraOptions = {}) {
  const jira = fakeJira({ features: [], slices: [], tasks: [] }, { extraIssues: issues, ...options });
  const tracker = new JiraTracker(
    config(overrides),
    { email: 'bot@example.com', token: 'tok-secret' },
    {
      fetch: jira.fetch,
    },
  );
  return { jira, tracker };
}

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
    expect(config().platformStories).toEqual({ platforms });
    const noRepo = config({ platformStories: { platforms: { web: { prefixes: [' [Web] '] } } } });
    expect(noRepo.platformStories).toEqual({ platforms: { web: { prefixes: ['[Web]'], repo: null } } });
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

describe('the words a title is searched by', () => {
  test('are its letters and digits in lower case, with nothing JQL could read as syntax', () => {
    expect(searchWords('verification status polling')).toBe('verification status polling');
    expect(searchWords('AND "x" OR (y) -z* ~w \\ wi-fi')).toBe('and x or y z w wi fi');
    expect(searchWords('!!! ???')).toBeNull();
  });

  test('are bounded', () => {
    const words = searchWords(`${'word '.repeat(5000)}${'x'.repeat(5000)}`) ?? '';
    expect(words.length).toBeLessThanOrEqual(200);
    expect(words.split(' ').length).toBeLessThanOrEqual(12);
    // A word cut short would match nothing, so one too long to send is left out instead.
    expect(searchWords(`short ${'x'.repeat(5000)}`)).toBe('short');
    expect(searchWords('x'.repeat(5000))).toBeNull();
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
      },
      {
        key: 'CLAIM-13',
        sliceKey: 'CLAIM-12',
        title: '[iOS] Verification status polling',
        stage: 'in-review',
        repo: 'your-org/ios-app',
        blockers: [],
        url: at('CLAIM-13'),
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
            'CLAIM-11, CLAIM-13 and CLAIM-14 are one slice here but sit under different features (CLAIM-102, CLAIM-101). It is shown under CLAIM-102.',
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
        'CLAIM-12 and CLAIM-13 are one slice here but sit under different features (CLAIM-101, CLAIM-102). It is shown under CLAIM-101.',
      ]);
    });

    test('a member with no feature is reported too', async () => {
      const ios = story('CLAIM-13', '[iOS] Verification status polling', 'In Dev', team('Mobile'));
      const { tracker } = make([...EPICS, AND, ios]);
      const { slices, problems } = await tracker.listSlices({});
      expect(slices[0]?.featureKey).toBe('CLAIM-101');
      expect(problems.map((p) => p.message)).toEqual([
        'CLAIM-12 and CLAIM-13 are one slice here but sit under different features (CLAIM-101, no feature). It is shown under CLAIM-101.',
      ]);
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
            'CLAIM-12 and CLAIM-13 are one slice here but have different owning teams (Mobile, Apple). It is shown as owned by Mobile.',
        },
      ]);
    });

    test('a team is asked for by the lead’s team', async () => {
      const { tracker } = make([...EPICS, AND, ios, story('CLAIM-30', 'Other', 'In Dev', team('Apple'))]);
      expect((await tracker.listSlices({ owningTeam: 'Mobile' })).slices.map((s) => s.key)).toEqual([
        'CLAIM-12',
      ]);
      const apple = await tracker.listSlices({ owningTeam: 'Apple' });
      expect(apple.slices.map((s) => s.key)).toEqual(['CLAIM-30']);
      // Nothing about another team's slice is reported to this one.
      expect(apple.problems).toEqual([]);
    });
  });

  describe('released members', () => {
    const done = story('CLAIM-13', '[iOS] Verification status polling', 'Released');

    test('still count: the slice is not done until every platform is', async () => {
      const { jira, tracker } = make([AND, done]);
      const { slices } = await tracker.listSlices({});
      // Released stories are fetched, or the group could not be seen whole.
      expect(jira.calls[0]?.body.jql).toBe('project = "CLAIM" AND issuetype = "Story" ORDER BY key ASC');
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
      'project = "CLAIM" AND issuetype = "Story" AND status NOT IN ("Bin") ORDER BY key ASC',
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
    expect(slices[0]).toMatchObject({ key: 'CLAIM-12', stage: 'ready', blockers: [blocker] });
    const { tasks } = await tracker.listTasks('CLAIM-12');
    expect(tasks.map((t) => [t.key, t.stage, t.blockers])).toEqual([
      ['CLAIM-12', 'in-testing', []],
      ['CLAIM-13', 'ready', [blocker]],
    ]);
  });

  test('a member in an unmapped status is hidden and counted, never guessed', async () => {
    const odd = story('CLAIM-11', '[iOS] Verification status polling', 'Mystery');
    const { tracker } = make([odd, AND]);
    const hidden = {
      code: 'unmapped_status',
      message: '1 task is hidden: the Jira status "Mystery" is not mapped to a stage.',
      status: 'Mystery',
      count: 1,
      of: 'task',
    };
    const { slices, problems } = await tracker.listSlices({});
    expect(slices.map((s) => [s.key, s.grouped?.from])).toEqual([['CLAIM-12', ['CLAIM-12']]]);
    expect(problems).toEqual([hidden]);
    expect(await tracker.listTasks('CLAIM-12')).toMatchObject({
      tasks: [{ key: 'CLAIM-12' }],
      problems: [hidden],
    });
    expect(await tracker.getSlice('CLAIM-11')).toMatchObject({ key: 'CLAIM-12' });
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
      stage: 'in-review',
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

    test('finds the siblings with one bounded text search, and trusts only an exact match', async () => {
      const { jira, tracker } = make([AND, IOS, lookalike, other]);
      // The fake answers the search with every story holding the words, in any order, as Jira may.
      expect((await tracker.getSlice('CLAIM-13'))?.grouped).toEqual({ from: ['CLAIM-12', 'CLAIM-13'] });
      expect(jira.calls.map((call) => call.method)).toEqual(['GET', 'POST', 'POST']);
      expect(jira.calls[1]?.body.jql).toBe(
        'project = "CLAIM" AND issuetype = "Story" AND summary ~ "verification status polling" ORDER BY key ASC',
      );
      expect(jira.calls[1]?.body.maxResults).toBeLessThanOrEqual(100);
    });

    test('is not found for a key that is no story, and never searches for one', async () => {
      const { jira, tracker } = make([...EPICS, AND, subtask('CLAIM-40', 'CLAIM-12')]);
      expect(await tracker.getSlice('CLAIM-101')).toBeNull();
      expect(await tracker.getSlice('CLAIM-40')).toBeNull();
      expect(await tracker.getSlice('CLAIM-999')).toBeNull();
      expect(await tracker.getSlice('OTHER-1')).toBeNull();
      expect(jira.calls.every((call) => call.method === 'GET')).toBe(true);
    });

    test('falls back to the one story when the search fails, and says so with the tasks', async () => {
      const jira = fakeJira({ features: [], slices: [], tasks: [] }, { extraIssues: [AND, IOS] });
      const failing: typeof fetch = async (input, init) => {
        if (String(init?.body ?? '').includes('summary ~')) {
          return new Response(JSON.stringify({ errorMessages: ['index down: secret detail'] }), {
            status: 503,
          });
        }
        return jira.fetch(input, init);
      };
      const tracker = new JiraTracker(config(), { email: 'e', token: 't' }, { fetch: failing });

      expect(await tracker.getSlice('CLAIM-13')).toMatchObject({
        key: 'CLAIM-13',
        title: 'Verification status polling',
        grouped: { from: ['CLAIM-13'] },
      });
      const { tasks, problems } = await tracker.listTasks('CLAIM-13');
      expect(tasks).toMatchObject([{ key: 'CLAIM-13', sliceKey: 'CLAIM-13', repo: 'your-org/ios-app' }]);
      expect(problems).toEqual([
        {
          code: 'platform_stories',
          message:
            'Jira could not be searched for the other stories of CLAIM-13, so it is shown on its own for now.',
        },
      ]);
    });

    test('half an answer to the search is not shown as if it were whole', async () => {
      const jira = fakeJira({ features: [], slices: [], tasks: [] }, { extraIssues: [AND, IOS, lookalike] });
      const failing: typeof fetch = async (input, init) => {
        const body = String(init?.body ?? '');
        // The first page, which holds the sibling, arrives; the second does not.
        if (body.includes('summary ~') && body.includes('nextPageToken')) throw new TypeError('fetch failed');
        return jira.fetch(input, init);
      };
      const tracker = new JiraTracker(config(), { email: 'e', token: 't' }, { fetch: failing });
      expect((await tracker.getSlice('CLAIM-13'))?.grouped).toEqual({ from: ['CLAIM-13'] });
      expect((await tracker.listTasks('CLAIM-13')).problems.map((p) => p.code)).toEqual(['platform_stories']);
    });

    test('a title with no words to search by is shown on its own, and says so', async () => {
      const { jira, tracker } = make([story('CLAIM-5', '[iOS] ???'), story('CLAIM-6', '[And] ???')]);
      expect((await tracker.getSlice('CLAIM-5'))?.grouped).toEqual({ from: ['CLAIM-5'] });
      expect(jira.calls).toHaveLength(1);
      expect((await tracker.listTasks('CLAIM-5')).problems.map((p) => p.code)).toEqual(['platform_stories']);
    });

    test('keeps to the scope when it looks for siblings, as the list does', async () => {
      const clause = 'updated >= -180d';
      const { jira, tracker } = make(
        [AND, IOS],
        { scope: { jql: clause, label: 'mobile' } },
        { scopeClauses: { [clause]: () => true } },
      );
      // The story asked for is still found; its sibling does not carry the label.
      expect((await tracker.getSlice('CLAIM-13'))?.grouped).toEqual({ from: ['CLAIM-13'] });
      expect(jira.calls[1]?.body.jql).toBe(
        'project = "CLAIM" AND issuetype = "Story" AND summary ~ "verification status polling" AND labels = "mobile" AND (updated >= -180d) ORDER BY key ASC',
      );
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
        ['CLAIM-13', 'CLAIM-12', 'your-org/ios-app', 'in-review'],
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
      // One listing and one read of the sub-tasks, however many slices: never a search per slice.
      expect(jira.calls.every((call) => call.method === 'POST')).toBe(true);
      expect(jira.calls.some((call) => String(call.body.jql).includes('summary ~'))).toBe(false);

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

  test('the scope still narrows what is listed', async () => {
    const clause = 'updated >= -180d';
    const { jira, tracker } = make(
      [...EPICS, AND, IOS, PLAIN, story('CLAIM-70', '[iOS] Old piece', 'Released')],
      { scope: { jql: clause, features: ['CLAIM-101'] } },
      { scopeClauses: { [clause]: (issue) => issue.key !== 'CLAIM-20' } },
    );
    const { slices } = await tracker.listSlices({});
    expect(jira.calls[0]?.body.jql).toBe(
      'project = "CLAIM" AND issuetype = "Story" AND parent IN ("CLAIM-101") AND (updated >= -180d) ORDER BY key ASC',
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
    test('a very long title is grouped, searched by a bounded query, and parses', async () => {
      const long = `Polling ${'again and '.repeat(3000)}`;
      const { jira, tracker } = make([
        story('CLAIM-1', `[iOS] ${long}`),
        story('CLAIM-2', `(And) - ${long}`),
      ]);
      const { slices } = await tracker.listSlices({});
      expect(slices.map((s) => s.grouped?.from)).toEqual([['CLAIM-1', 'CLAIM-2']]);
      SliceSchema.parse(slices[0]);
      expect((await tracker.getSlice('CLAIM-2'))?.grouped).toEqual({ from: ['CLAIM-1', 'CLAIM-2'] });
      const search = jira.calls.find((call) => String(call.body?.jql).includes('summary ~'));
      expect(String(search?.body.jql).length).toBeLessThan(400);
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
      expect(jira.calls[1]?.body.jql).toBe(
        'project = "CLAIM" AND issuetype = "Story" AND summary ~ "poll ing or project claim order by key" ORDER BY key ASC',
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
