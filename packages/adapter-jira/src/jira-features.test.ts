import { sampleData } from '@rangefinder-dev/adapter-memory';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
import { JiraTracker, MAX_FEATURE_STORIES, MAX_FEATURES } from './jira-tracker.js';
import {
  type FakeJiraOptions,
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
    rankField: RANK_FIELD,
    ...overrides,
  });
const credentials = { email: 'bot@example.com', token: 'tok-secret' };
/** The sample as one Jira project holds it: its six features are CLAIM-101 to CLAIM-106. */
const seed = () => singleProjectSeed(sampleData());
const empty = () => ({ features: [], slices: [], tasks: [] });

function make(
  options: FakeJiraOptions = {},
  overrides: Record<string, unknown> = {},
  given: ReturnType<typeof seed> = seed(),
) {
  const jira = fakeJira(given, options);
  const tracker = new JiraTracker(config(overrides), credentials, { fetch: jira.fetch });
  const searches = () =>
    jira.calls
      .filter((call) => call.path === '/rest/api/3/search/jql')
      .map((call) => (call.body as { jql: string }).jql);
  const list = async () => {
    if (!tracker.listFeatures) throw new Error('this tracker lists no features');
    return tracker.listFeatures();
  };
  return { jira, tracker, searches, list };
}
const epic = (key: string, more: Record<string, unknown> = {}): JiraIssue => ({
  key,
  fields: {
    summary: `Epic ${key}`,
    issuetype: { name: 'Epic' },
    status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
    labels: [],
    ...more,
  },
});
const story = (key: string, parent: string, status = 'Backlog'): JiraIssue => ({
  key,
  fields: {
    summary: `Story ${key}`,
    issuetype: { name: 'Story' },
    status: { name: status },
    parent: { key: parent, fields: { issuetype: { name: 'Epic' } } },
    labels: [],
  },
});

describe('listing the features, for the roadmap', () => {
  test('gives the open epics of the project in key order, each with how many stories it has and how many are out', async () => {
    const { list } = make();
    const { features, problems } = await list();
    expect(problems).toEqual([]);
    const given = seed();
    expect(features.map((one) => one.feature)).toEqual(
      given.features.map((feature) => ({
        key: feature.key,
        title: feature.title,
        url: `https://example.atlassian.net/browse/${feature.key}`,
        // The stage the epic's status maps to, where the sample says one for it.
        ...(feature.stage === undefined ? {} : { stage: feature.stage }),
      })),
    );
    for (const { feature, slices, released } of features) {
      const own = given.slices.filter((slice) => slice.featureKey === feature.key);
      expect(slices).toBe(own.length);
      expect(released).toBe(own.filter((slice) => ['released', 'closed'].includes(slice.stage)).length);
    }
    // The sample's bare noun: an epic nobody has sliced.
    expect(features.find((one) => one.feature.title === 'Pay monthly')?.slices).toBe(0);
    expect(features.some((one) => (one.released ?? 0) > 0)).toBe(true);
  });

  test('costs two searches for the sample: one for the epics, one for the stories under them', async () => {
    // Pages of a hundred, as Jira gives them: the fake's own are two, to exercise paging elsewhere.
    const { list, searches, jira } = make({ pageSize: 100 });
    await list();
    expect(jira.calls).toHaveLength(2);
    expect(searches()).toEqual([
      'project = "CLAIM" AND issuetype = "Epic" AND statusCategory != Done ORDER BY key ASC',
      'project = "CLAIM" AND issuetype = "Story" AND parent IN ("CLAIM-101", "CLAIM-102", "CLAIM-103", "CLAIM-104", "CLAIM-105", "CLAIM-106") ORDER BY key ASC',
    ]);
    // Only what is needed is asked for: no descriptions, no comments.
    expect(jira.calls.map((call) => (call.body as { fields: string[] }).fields)).toEqual([
      ['summary', 'issuetype', 'status'],
      ['parent', 'issuetype', 'status', 'labels'],
    ]);
  });

  test('says where an epic stands from the stage its status is mapped to, and says nothing where the status is not mapped; no request more', async () => {
    const epics = [
      epic('CLAIM-901', { status: { name: 'Proposed', statusCategory: { key: 'new' } } }),
      epic('CLAIM-902', { status: { name: 'Being Sliced', statusCategory: { key: 'new' } } }),
      epic('CLAIM-903', { status: { name: 'Sliced', statusCategory: { key: 'new' } } }),
      epic('CLAIM-904'),
    ];
    const { list, jira } = make({ extraIssues: epics, pageSize: 100 }, {}, empty());
    const { features } = await list();
    expect(features.map((one) => [one.feature.key, one.feature.stage])).toEqual([
      ['CLAIM-901', 'proposed'],
      ['CLAIM-902', 'being-sliced'],
      ['CLAIM-903', 'sliced'],
      // "In Progress" is mapped to nothing: the stage is not guessed, and the key is not there.
      ['CLAIM-904', undefined],
    ]);
    expect('stage' in (features[3]?.feature ?? {})).toBe(false);
    expect(jira.calls).toHaveLength(2);
  });

  test('a label may say the stage of an epic, as it does of a story, and then labels are asked for; without the setting they are not', async () => {
    const epics = [
      epic('CLAIM-901', {
        status: { name: 'Backlog', statusCategory: { key: 'new' } },
        labels: ['rf-sliced'],
      }),
    ];
    const withLabels = make({ extraIssues: epics }, { stageLabels: { sliced: 'rf-sliced' } }, empty());
    expect((await withLabels.list()).features[0]?.feature.stage).toBe('sliced');
    expect((withLabels.jira.calls.at(0)?.body as { fields: string[] } | undefined)?.fields).toEqual([
      'summary',
      'issuetype',
      'status',
      'labels',
    ]);
    const without = make({ extraIssues: epics }, {}, empty());
    expect((await without.list()).features[0]?.feature.stage).toBe('backlog');
    expect((without.jira.calls.at(0)?.body as { fields: string[] } | undefined)?.fields).toEqual([
      'summary',
      'issuetype',
      'status',
    ]);
  });

  test('with no open epic, the stories are not asked about at all', async () => {
    const { list, jira } = make({}, {}, empty());
    expect(await list()).toEqual({ features: [], problems: [] });
    expect(jira.calls).toHaveLength(1);
  });

  test('leaves out an epic that is done, and anything an answer looser than the question brought back', async () => {
    const { list } = make(
      {
        extraIssues: [
          epic('CLAIM-900', { status: { name: 'Done', statusCategory: { key: 'done' } } }),
          epic('CLAIM-901'),
        ],
      },
      {},
      empty(),
    );
    expect((await list()).features.map((one) => one.feature.key)).toEqual(['CLAIM-901']);
    // Jira answers more loosely than it was asked: a done epic and a story come back among the epics.
    const loose = make({ extraIssues: [epic('CLAIM-901')] }, {}, empty());
    const real = loose.jira.fetch;
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await real(input, init);
      const jql = init?.body ? (JSON.parse(String(init.body)) as { jql?: string }).jql : undefined;
      if (!jql?.includes('issuetype = "Epic"')) return response;
      const body = (await response.json()) as { issues: JiraIssue[] };
      body.issues.push(
        epic('CLAIM-950', { status: { name: 'Done', statusCategory: { key: 'done' } } }),
        story('CLAIM-951', 'CLAIM-901'),
        epic('OTHER-1'),
      );
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof globalThis.fetch;
    const tracker = new JiraTracker(config(), credentials, { fetch });
    expect((await tracker.listFeatures?.())?.features.map((one) => one.feature.key)).toEqual(['CLAIM-901']);
  });

  test('a scope by label or by JQL is asked of the epic itself, and a scope by features names the epics', async () => {
    const epics = [epic('CLAIM-901', { labels: ['mobile'] }), epic('CLAIM-902'), epic('OTHER-7')];
    const labelled = make({ extraIssues: epics }, { scope: { label: 'mobile' } }, empty());
    expect((await labelled.list()).features.map((one) => one.feature.key)).toEqual(['CLAIM-901']);
    expect(labelled.searches()[0]).toBe(
      'project = "CLAIM" AND issuetype = "Epic" AND statusCategory != Done AND labels = "mobile" ORDER BY key ASC',
    );

    const clause = 'labels = mobile';
    const byJql = make(
      {
        extraIssues: epics,
        scopeClauses: { [clause]: (issue) => (issue.fields.labels as string[]).includes('mobile') },
      },
      { scope: { jql: clause } },
      empty(),
    );
    expect((await byJql.list()).features.map((one) => one.feature.key)).toEqual(['CLAIM-901']);
    expect(byJql.searches()[0]).toBe(
      'project = "CLAIM" AND issuetype = "Epic" AND statusCategory != Done AND (labels = mobile) ORDER BY key ASC',
    );

    // A feature may live in another project than its slices: the keys say which, not the project.
    const named = make({ extraIssues: epics }, { scope: { features: ['OTHER-7', 'CLAIM-902'] } }, empty());
    expect((await named.list()).features.map((one) => one.feature.key)).toEqual(['CLAIM-902', 'OTHER-7']);
    expect(named.searches()[0]).toBe(
      'key IN ("OTHER-7", "CLAIM-902") AND issuetype = "Epic" AND statusCategory != Done ORDER BY key ASC',
    );
    // The stories are looked for under the epics found, whatever the scope: a feature whose
    // stories are all out of scope is still a feature that has been sliced.
    expect(named.searches()[1]).toBe(
      'project = "CLAIM" AND issuetype = "Story" AND parent IN ("CLAIM-902", "OTHER-7") ORDER BY key ASC',
    );
  });

  test('a scope by sprints cannot say which features have no slices, so that tracker lists none', () => {
    const { tracker } = make({}, { scope: { sprints: { board: 7 } } });
    expect(tracker.listFeatures).toBeUndefined();
    expect(make().tracker.listFeatures).toBeTypeOf('function');
  });

  test(`reads at most ${MAX_FEATURES} epics, and says so when there are more`, async () => {
    const many = Array.from({ length: MAX_FEATURES + 5 }, (_, n) => epic(`CLAIM-${1000 + n}`));
    const { list, jira } = make({ extraIssues: many, pageSize: 100 }, {}, empty());
    const { features, problems } = await list();
    expect(features).toHaveLength(MAX_FEATURES);
    expect(features[0]?.feature.key).toBe('CLAIM-1000');
    expect(problems).toEqual([
      {
        code: 'too_many_features',
        message: `Only the first ${MAX_FEATURES} open features were read, in key order: any after them that have no slices are not shown.`,
      },
    ]);
    // 201 epics in pages of 100 is three requests, and 200 parents is two searches for stories.
    expect(jira.calls).toHaveLength(5);
  });

  test(`looks through at most ${MAX_FEATURE_STORIES} stories; past that a feature with none seen is not called unsliced`, async () => {
    const stories = Array.from({ length: MAX_FEATURE_STORIES + 1 }, (_, n) =>
      story(`CLAIM-${2000 + n}`, 'CLAIM-901'),
    );
    const { list, jira } = make(
      { extraIssues: [epic('CLAIM-901'), epic('CLAIM-902'), ...stories], pageSize: 100 },
      {},
      empty(),
    );
    const { features, problems } = await list();
    // CLAIM-902 may have stories among those not looked at: it is left out, never shown as a bare noun.
    expect(features.map((one) => one.feature.key)).toEqual(['CLAIM-901']);
    expect(features[0]?.slices).toBe(MAX_FEATURE_STORIES);
    expect(features[0]?.released).toBeUndefined();
    // One search for the two epics, then 2,001 stories asked for in pages of 100: 21 requests more.
    expect(jira.calls).toHaveLength(22);
    expect(problems).toEqual([
      {
        code: 'too_many_features',
        message: `Only ${MAX_FEATURE_STORIES} stories under the open features were looked through, and there are more: features with no slices are not shown, because the rest could not be told from them.`,
      },
    ]);
  });

  test('where stories are shown several as one slice, how many are out is not said: stories are not slices', async () => {
    const { list } = make(
      { extraIssues: [epic('CLAIM-901'), story('CLAIM-2000', 'CLAIM-901', 'Released')] },
      { platformStories: { platforms: { ios: { prefixes: ['[iOS]'] }, android: { prefixes: ['[And]'] } } } },
      empty(),
    );
    const { features } = await list();
    expect(features).toEqual([
      {
        feature: {
          key: 'CLAIM-901',
          title: 'Epic CLAIM-901',
          url: 'https://example.atlassian.net/browse/CLAIM-901',
        },
        slices: 1,
      },
    ]);
  });

  test('fails as any other reading does when Jira is out, and names no cause to the caller', async () => {
    const { list, jira } = make();
    jira.failNext(503);
    await expect(list()).rejects.toBeInstanceOf(PortUnavailableError);
  });
});
