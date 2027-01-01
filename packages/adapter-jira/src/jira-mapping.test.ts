import { sampleData } from '@rangefinder-dev/adapter-memory';
import { AuthoringRefusedError } from '@rangefinder-dev/ports';
import { CONTRACT_ACTOR as ACTOR, trackerContract, trackerWriterContract } from '@rangefinder-dev/testing';
import { describe, expect, test } from 'vitest';
import { adfToText } from './adf.js';
import {
  ISSUE_MAPPINGS,
  isFeatureIssueType,
  isSliceIssueType,
  issueTypesOf,
  JiraTrackerConfigSchema,
  mappingOf,
  sliceIssueTypeJql,
} from './config.js';
import {
  mappingFindings,
  mappingLines,
  type ProjectIssueType,
  readProjectIssueTypes,
} from './issue-type-check.js';
import { JiraAuthoring } from './jira-authoring.js';
import { JiraTracker } from './jira-tracker.js';
import { JiraTrackerWriter } from './jira-tracker-writer.js';
import { apiTokenCredential } from './person-credential.js';
import {
  BOOK_TYPE_NAMES,
  CLASSIC_TYPE_NAMES,
  type FakeJiraOptions,
  fakeJira,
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
    rankField: null,
    writes: { enabled: true },
    ...overrides,
  });
const credentials = { email: 'bot@example.com', token: 'tok-secret' };
const seed = () => singleProjectSeed(sampleData());

/** Each mapping with the config that names it, and the names the fake lays the project out with. */
const BOTH = [
  ['feature-epic', { mapping: 'feature-epic' }, CLASSIC_TYPE_NAMES],
  ['slice-epic', { mapping: 'slice-epic' }, BOOK_TYPE_NAMES],
  ['not named', {}, CLASSIC_TYPE_NAMES],
] as const;

describe('what a config reads by', () => {
  test('a config that names nothing reads as feature-epic, as it always did, and says it is not named', () => {
    const c = config();
    expect(c.mapping).toBeUndefined();
    expect(c.issueTypes).toBeUndefined();
    expect(mappingOf(c)).toEqual({ mapping: 'feature-epic', named: false });
    expect(issueTypesOf(c)).toEqual({ feature: 'Epic', slice: 'Story', task: 'Sub-task' });
  });

  test('slice-epic is the book: Initiative, Epic, Task', () => {
    const c = config({ mapping: 'slice-epic' });
    expect(mappingOf(c)).toEqual({ mapping: 'slice-epic', named: true });
    expect(issueTypesOf(c)).toEqual({ feature: 'Initiative', slice: 'Epic', task: 'Task' });
    expect(sliceIssueTypeJql(c)).toBe('issuetype = "Epic"');
    expect(isSliceIssueType(c, 'epic')).toBe(true);
    expect(isSliceIssueType(c, 'Story')).toBe(false);
    expect(isFeatureIssueType(c, 'initiative')).toBe(true);
  });

  test('a name written in tracker.issueTypes wins over the mapping, one at a time', () => {
    const c = config({ mapping: 'slice-epic', issueTypes: { task: 'Story' } });
    expect(issueTypesOf(c)).toEqual({ feature: 'Initiative', slice: 'Epic', task: 'Story' });
    const old = config({ issueTypes: { slice: 'Work item' } });
    expect(issueTypesOf(old)).toEqual({ feature: 'Epic', slice: 'Work item', task: 'Sub-task' });
  });

  test('feature: null says there is no type above a slice, under either mapping', () => {
    for (const mapping of ISSUE_MAPPINGS) {
      const c = config({ mapping, issueTypes: { feature: null } });
      expect(issueTypesOf(c).feature).toBeNull();
      expect(isFeatureIssueType(c, 'Epic')).toBe(false);
      expect(isFeatureIssueType(c, 'Initiative')).toBe(false);
    }
  });

  test('an unknown mapping is refused', () => {
    expect(() => config({ mapping: 'story-epic' })).toThrow(/mapping/);
  });

  test('a scope by sprints cannot be used with slice-epic: an epic is in no sprint', () => {
    expect(() => config({ mapping: 'slice-epic', scope: { sprints: { board: 4 } } })).toThrow(
      /slice-epic.*no sprint/,
    );
    expect(config({ mapping: 'feature-epic', scope: { sprints: { board: 4 } } }).scope?.sprints?.board).toBe(
      4,
    );
    expect(config({ scope: { sprints: { board: 4 } } }).scope?.sprints?.board).toBe(4);
    expect(config({ mapping: 'slice-epic', scope: { label: 'wanted' } }).scope?.label).toBe('wanted');
  });

  test('a slice type and a task type that are the same would read every ticket twice', () => {
    expect(() => config({ mapping: 'slice-epic', issueTypes: { task: 'epic' } })).toThrow(
      /also tracker\.issueTypes\.slice/,
    );
  });

  test('a type another setting uses is refused against the names the mapping gives, not only the written ones', () => {
    expect(() => config({ mapping: 'slice-epic', defects: { issueType: 'Epic' } })).toThrow(
      /also tracker\.issueTypes\.slice/,
    );
    expect(() => config({ mapping: 'slice-epic', defects: { issueType: 'Task' } })).toThrow(
      /also tracker\.issueTypes\.task/,
    );
    // The same name is a defect type's trouble only under the mapping that reads it as a slice.
    expect(config({ defects: { issueType: 'Task' } }).defects?.issueType).toBe('Task');
    expect(() => config({ mapping: 'slice-epic', releases: { issueType: 'Initiative' } })).toThrow(
      /tracker\.issueTypes\.feature/,
    );
  });
});

function laid(
  mapping: Record<string, unknown>,
  names: typeof CLASSIC_TYPE_NAMES,
  options: FakeJiraOptions = {},
) {
  const jira = fakeJira(seed(), { typeNames: names, pageSize: 2, ...options });
  const tracker = new JiraTracker(config(mapping), credentials, { fetch: jira.fetch });
  const searches = () =>
    jira.calls
      .filter((call) => call.path === '/rest/api/3/search/jql')
      .map((call) => (call.body as { jql: string }).jql);
  return { jira, tracker, searches };
}

describe('the same walk of the boards under each mapping', () => {
  test('the slices, their features and their tasks read the same under every mapping', async () => {
    const seen: unknown[] = [];
    for (const [, mapping, names] of BOTH) {
      const { tracker } = laid(mapping, names);
      const { slices } = await tracker.listSlices({});
      const keys = slices.map((slice) => slice.key);
      const { tasks } = await tracker.listTasksFor(keys);
      seen.push({
        slices: slices.map((s) => [s.key, s.featureKey ?? null, s.stage]),
        tasks: tasks.map((t) => [t.key, t.sliceKey, t.stage]),
      });
    }
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
    const first = seen[0] as { slices: unknown[]; tasks: unknown[] };
    expect(first.slices.length).toBeGreaterThan(3);
    expect(first.tasks.length).toBeGreaterThan(3);
  });

  test('the searches name the types the mapping reads: Epic for slices and Task for tasks under slice-epic', async () => {
    const { tracker, searches } = laid({ mapping: 'slice-epic' }, BOOK_TYPE_NAMES);
    const { slices } = await tracker.listSlices({});
    await tracker.listTasksFor(slices.map((s) => s.key));
    const all = searches().join('\n');
    expect(all).toContain('issuetype = "Epic"');
    expect(all).toContain('issuetype = "Task"');
    expect(all).not.toContain('"Story"');
    expect(all).not.toContain('"Sub-task"');
    const classic = laid({}, CLASSIC_TYPE_NAMES);
    const listed = await classic.tracker.listSlices({});
    await classic.tracker.listTasksFor(listed.slices.map((s) => s.key));
    expect(classic.searches().join('\n')).toContain('issuetype = "Story"');
    expect(classic.searches().join('\n')).toContain('issuetype = "Sub-task"');
  });

  test('the features, with how many slices each has, read the same under both', async () => {
    const found: unknown[] = [];
    for (const [, mapping, names] of BOTH.slice(0, 2)) {
      const { tracker } = laid(mapping, names);
      if (!tracker.listFeatures) throw new Error('no features');
      const { features } = await tracker.listFeatures();
      found.push(features.map((f) => [f.key, f.title]));
    }
    expect(found[1]).toEqual(found[0]);
    expect((found[0] as unknown[]).length).toBeGreaterThan(0);
  });

  test('a feature a slice is under is its parent only when the parent is of the feature type', async () => {
    // The seed is laid out with the classic names, but the config reads by the book's: no parent is a feature.
    const { tracker } = laid({ mapping: 'slice-epic' }, CLASSIC_TYPE_NAMES);
    const { slices } = await tracker.listSlices({});
    expect(slices.every((slice) => slice.featureKey === undefined || slice.featureKey === null)).toBe(true);
  });

  test('with no feature type, no feature is read and no search for one is made', async () => {
    const { tracker, searches } = laid(
      { mapping: 'slice-epic', issueTypes: { feature: null } },
      BOOK_TYPE_NAMES,
    );
    if (!tracker.listFeatures) throw new Error('no features');
    expect(await tracker.listFeatures()).toEqual({ features: [], problems: [] });
    expect(searches()).toEqual([]);
    expect(await tracker.getFeature('CLAIM-101')).toBeNull();
  });
});

describe('creating tasks under a slice', () => {
  test.each([
    ['feature-epic', 'Sub-task', CLASSIC_TYPE_NAMES],
    ['slice-epic', 'Task', BOOK_TYPE_NAMES],
  ] as const)('%s: a task is made as a %s, with the slice as its parent', async (mapping, type, names) => {
    const jira = fakeJira(seed(), { typeNames: names });
    const writer = new JiraTrackerWriter(config({ mapping }), credentials, { fetch: jira.fetch });
    const tracker = new JiraTracker(config({ mapping }), credentials, { fetch: jira.fetch });
    const slice = (await tracker.listSlices({})).slices.find((s) => s.stage !== 'released');
    if (!slice) throw new Error('no open slice in the sample');
    const made = await writer.createTasks(
      slice.key,
      [{ ref: 'T9', title: 'A new task', description: 'What it changes.', repo: null }],
      ACTOR,
    );
    expect(made?.created).toHaveLength(1);
    const post = jira.calls.at(-1)?.body.fields;
    expect(post.issuetype).toEqual({ name: type });
    expect(post.parent).toEqual({ key: slice.key });
    const read = await tracker.listTasksFor([slice.key]);
    expect(read.tasks.map((t) => t.key)).toContain(made?.created[0]?.key);
  });

  test('authoring: a feature is the feature type, and a slice under it is the slice type', async () => {
    const jira = fakeJira(seed(), {
      typeNames: BOOK_TYPE_NAMES,
      accounts: {
        'bot@example.com:tok-secret': { accountId: 'acc-bot', displayName: 'Bot' },
        'ada@example.com:tok': { accountId: 'acc-ada', displayName: 'Ada', emailAddress: 'ada@example.com' },
      },
    });
    const cfg = config({ mapping: 'slice-epic', moves: { enabled: true }, authoring: { enabled: true } });
    const tracker = new JiraTracker(cfg, credentials, { fetch: jira.fetch });
    const authoring = new JiraAuthoring(cfg, { fetch: jira.fetch, names: () => tracker.names() });
    const as = apiTokenCredential('ada@example.com', 'tok');
    const feature = await authoring.createFeature({ as, title: 'A feature' });
    expect(jira.issue(feature.key)?.fields.issuetype).toEqual({ name: 'Initiative' });
    const slice = await authoring.createSlice({
      as,
      featureKey: feature.key,
      title: 'A slice',
      outcome: 'What a user can do.',
    });
    expect(jira.issue(slice.key)?.fields.issuetype).toEqual({ name: 'Epic' });
  });

  test('authoring with no feature type makes no feature', async () => {
    const jira = fakeJira(seed(), { typeNames: BOOK_TYPE_NAMES });
    const cfg = config({
      mapping: 'slice-epic',
      issueTypes: { feature: null },
      moves: { enabled: true },
      authoring: { enabled: true },
    });
    const tracker = new JiraTracker(cfg, credentials, { fetch: jira.fetch });
    const authoring = new JiraAuthoring(cfg, { fetch: jira.fetch, names: () => tracker.names() });
    const as = apiTokenCredential('ada@example.com', 'tok');
    await expect(authoring.createFeature({ as, title: 'A feature' })).rejects.toBeInstanceOf(
      AuthoringRefusedError,
    );
  });
});

// The shared behaviour of a tracker and its writer, run again over a project laid out the book's way.
trackerContract(
  'JiraTracker, mapping slice-epic (fake Jira, page size 2)',
  async (given) =>
    new JiraTracker(config({ mapping: 'slice-epic', defects: {} }), credentials, {
      fetch: fakeJira(given, { pageSize: 2, typeNames: BOOK_TYPE_NAMES }).fetch,
    }),
  seed(),
);

trackerWriterContract(
  'JiraTrackerWriter, mapping slice-epic (fake Jira, page size 2)',
  async (given) => {
    const jira = fakeJira(given, { pageSize: 2, typeNames: BOOK_TYPE_NAMES });
    const cfg = config({ mapping: 'slice-epic' });
    return {
      writer: new JiraTrackerWriter(cfg, credentials, { fetch: jira.fetch }),
      tracker: new JiraTracker(cfg, credentials, { fetch: jira.fetch }),
      notes: async (sliceKey) =>
        jira.comments(sliceKey).map((comment) => {
          const lines = adfToText(comment.body).split('\n');
          const marker = (lines.pop() ?? '').replace(/^rangefinder:/, '');
          const by = lines.at(-1)?.match(/^Recorded by Rangefinder on behalf of (.*)\.$/)?.[1] ?? null;
          if (by !== null) lines.pop();
          return { marker, text: lines.join('\n').trimEnd(), by };
        }),
      taskDescription: async (taskKey) => adfToText(jira.issue(taskKey)?.fields.description),
      failNext: () => jira.failNext(503),
      foreignSliceKey: 'OTHER-1',
    };
  },
  seed(),
);

const TYPES = {
  epic: { name: 'Epic', subtask: false, level: 1 },
  story: { name: 'Story', subtask: false, level: 0 },
  task: { name: 'Task', subtask: false, level: 0 },
  sub: { name: 'Sub-task', subtask: true, level: -1 },
  initiative: { name: 'Initiative', subtask: false, level: 2 },
} satisfies Record<string, ProjectIssueType>;
const project = (...kinds: Array<keyof typeof TYPES>): ProjectIssueType[] => kinds.map((kind) => TYPES[kind]);

describe('what the issue types of the project say about the mapping', () => {
  test('the words say which mapping is read, and when it is only the default', () => {
    expect(mappingLines(config())[0]).toMatch(/feature-epic, because tracker\.mapping is not set/);
    expect(mappingLines(config())[0]).toMatch(/follows the book \(slice-epic\)/);
    expect(mappingLines(config({ mapping: 'slice-epic' }))[0]).toBe(
      "Issue type mapping: slice-epic (tracker.mapping), Epic = slice, a level above it = feature, Story or Task = task (the book's).",
    );
    expect(mappingLines(config({ mapping: 'slice-epic' }))[1]).toBe(
      'Read as: feature "Initiative", slice "Epic", task "Task".',
    );
    expect(mappingLines(config({ mapping: 'slice-epic', issueTypes: { feature: null } }))[1]).toMatch(
      /feature none \(no feature is read\)/,
    );
  });

  test('a project that spells the sub-task type "Subtask" is told so', () => {
    const found = mappingFindings(config(), [TYPES.epic, TYPES.story, { ...TYPES.sub, name: 'Subtask' }]);
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toMatch(/no issue type "Sub-task"/);
    expect(found[0]?.fix).toContain('(the project has "Subtask")');
  });

  test('a project that fits the mapping has no finding, under each mapping', () => {
    expect(mappingFindings(config(), project('epic', 'story', 'sub'))).toEqual([]);
    expect(mappingFindings(config({ mapping: 'feature-epic' }), project('epic', 'story', 'sub'))).toEqual([]);
    expect(
      mappingFindings(config({ mapping: 'slice-epic' }), project('initiative', 'epic', 'task', 'story')),
    ).toEqual([]);
  });

  test('slice-epic on a plan with no level above epic names the setting to change', () => {
    const found = mappingFindings(config({ mapping: 'slice-epic' }), project('epic', 'task', 'story'));
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toMatch(/no issue type "Initiative".*feature.*tracker\.mapping is slice-epic/);
    expect(found[0]?.fix).toMatch(/tracker\.issueTypes\.feature.*null/);
    expect(
      mappingFindings(
        config({ mapping: 'slice-epic', issueTypes: { feature: null } }),
        project('epic', 'task'),
      ),
    ).toEqual([]);
  });

  test('a sub-task as the task under an epic is a mismatch Jira would refuse', () => {
    const found = mappingFindings(
      config({ mapping: 'slice-epic', issueTypes: { feature: null, task: 'Sub-task' } }),
      project('epic', 'sub'),
    );
    expect(found.map((f) => f.message).join(' ')).toMatch(/sub-task cannot have an epic as its parent/);
    expect(found[0]?.fix).toMatch(/feature-epic/);
  });

  test('a task that is not a sub-task under a story is the other mismatch', () => {
    const found = mappingFindings(config({ issueTypes: { task: 'Task' } }), project('epic', 'story', 'task'));
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toMatch(/cannot have a story as its parent/);
    expect(found[0]?.message).toMatch(/tracker\.mapping is not set, so it reads as feature-epic/);
    expect(found[0]?.fix).toMatch(/slice-epic/);
  });

  test('a slice type that is not at the epic level, or is a sub-task, is said', () => {
    expect(
      mappingFindings(
        config({ mapping: 'slice-epic', issueTypes: { slice: 'Story' } }),
        project('initiative', 'story', 'task'),
      )
        .map((f) => f.message)
        .join(' '),
    ).toMatch(/not at Jira's epic level/);
    expect(
      mappingFindings(config({ issueTypes: { slice: 'Sub-task', task: 'Task' } }), project('epic', 'sub'))
        .map((f) => f.message)
        .join(' '),
    ).toMatch(/sub-task type, so it cannot be a slice/);
  });

  test('a feature type that is not above the slice type is said', () => {
    const found = mappingFindings(
      config({ mapping: 'slice-epic', issueTypes: { feature: 'Story' } }),
      project('epic', 'story', 'task'),
    );
    expect(found.map((f) => f.message).join(' ')).toMatch(/is not above/);
  });

  test('a type that the project does not say about is not guessed at', () => {
    const unknown: ProjectIssueType[] = [
      { name: 'Epic', subtask: null, level: null },
      { name: 'Task', subtask: null, level: null },
    ];
    expect(
      mappingFindings(config({ mapping: 'slice-epic', issueTypes: { feature: null } }), unknown),
    ).toEqual([]);
  });

  test('the answer of Jira is read without trusting its shape', () => {
    expect(
      readProjectIssueTypes({
        issueTypes: [
          { name: 'Epic', hierarchyLevel: 1 },
          { name: 'Sub-task', subtask: true },
        ],
      }),
    ).toEqual([
      { name: 'Epic', subtask: false, level: 1 },
      { name: 'Sub-task', subtask: true, level: -1 },
    ]);
    expect(readProjectIssueTypes({ issueTypes: [{ name: 'Bug' }] })).toEqual([
      { name: 'Bug', subtask: null, level: null },
    ]);
    expect(readProjectIssueTypes({})).toBeNull();
    expect(readProjectIssueTypes('<html>')).toBeNull();
    expect(readProjectIssueTypes({ issueTypes: [{ name: 7 }] })).toBeNull();
  });

  test('the tracker reads the types of the project with one read-only request', async () => {
    const jira = fakeJira(seed(), {
      projectIssueTypes: [
        { name: 'Epic', subtask: false, hierarchyLevel: 1 },
        { name: 'Task', subtask: false, hierarchyLevel: 0 },
      ],
    });
    const tracker = new JiraTracker(config({ mapping: 'slice-epic' }), credentials, { fetch: jira.fetch });
    const types = await tracker.projectIssueTypes();
    expect(types?.map((t) => t.name)).toEqual(['Epic', 'Task']);
    expect(jira.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /rest/api/3/project/CLAIM?expand=issueTypes',
    ]);
    expect(mappingFindings(config({ mapping: 'slice-epic' }), types ?? []).map((f) => f.message)[0]).toMatch(
      /Initiative/,
    );
  });
});
