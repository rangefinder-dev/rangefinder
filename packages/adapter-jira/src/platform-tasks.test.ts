import { CONTRACT_ACTOR as ACTOR } from '@rangefinder-dev/testing';
import { describe, expect, test } from 'vitest';
import { JiraTrackerConfigSchema, platformRepos } from './config.js';
import { JiraTracker } from './jira-tracker.js';
import { JiraTrackerWriter } from './jira-tracker-writer.js';
import { fakeJira, type JiraIssue, STAGE_TO_STATUS } from './test-support/fake-jira.js';

/*
 * The tasks of a slice shown from several stories are owned by repo: each platform says which
 * repos are its own, and a task goes under the story of the platform that has its repo. Against
 * the fake Jira, through the tracker's own grouping.
 */

const statusMap = Object.fromEntries(
  Object.entries(STAGE_TO_STATUS)
    .filter(([stage]) => !['proposed', 'being-sliced', 'sliced', 'committed', 'closed'].includes(stage))
    .map(([stage, status]) => [status, stage]),
);
const platforms = {
  ios: { prefixes: ['[iOS]'], repos: ['insurer/ios-app'] },
  android: { prefixes: ['[And]'], repo: 'insurer/android-app' },
  backend: { prefixes: ['[BE]'], repos: ['insurer-services/*'] },
};
const base = {
  kind: 'jira',
  baseUrl: 'https://example.atlassian.net',
  projectKey: 'CLAIM',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap,
  writes: { enabled: true },
};
const config = (overrides: Record<string, unknown> = {}) =>
  JiraTrackerConfigSchema.parse({ ...base, platformStories: { platforms }, ...overrides });
const credentials = { email: 'bot@example.com', token: 'tok-secret' };

const issue = (key: string, summary: string, extra: Record<string, unknown> = {}): JiraIssue => ({
  key,
  fields: {
    summary,
    issuetype: { name: 'Story' },
    status: { name: 'Ready for Dev' },
    updated: '2026-11-20T10:00:00.000+1100',
    labels: [],
    description: null,
    ...extra,
  },
});
const subtask = (key: string, parent: string, summary: string, labels: string[] = []): JiraIssue =>
  issue(key, summary, { issuetype: { name: 'Sub-task' }, parent: { key: parent }, labels });

/** One slice of two stories (CLAIM-12 leads) with a sub-task under each, and a story on its own with one. */
const board = (): JiraIssue[] => [
  issue('CLAIM-12', '[And] Status polling'),
  issue('CLAIM-13', '[iOS] Status polling'),
  issue('CLAIM-20', 'A story on its own'),
  subtask('CLAIM-40', 'CLAIM-13', 'Poll on iOS'),
  subtask('CLAIM-41', 'CLAIM-12', 'Poll on Android'),
  subtask('CLAIM-42', 'CLAIM-20', 'Its own task'),
];

function make(overrides: Record<string, unknown> = {}, options: { searchLag?: boolean } = {}) {
  const fake = fakeJira(
    { features: [], slices: [], tasks: [] },
    { extraIssues: board(), pageSize: 100, ...options },
  );
  const tracker = new JiraTracker(config(overrides), credentials, { fetch: fake.fetch });
  const writer = new JiraTrackerWriter(config(overrides), credentials, {
    fetch: fake.fetch,
    ...(overrides.platformStories === undefined
      ? {
          stories: {
            groupings: (keys, asked) => tracker.storyGroupings(keys, asked),
            notes: (key) => tracker.sliceNotes(key),
            wrote: () => tracker.forgetNotes(),
          },
        }
      : {}),
  });
  const created = () =>
    fake.calls
      .filter((call) => call.method === 'POST' && call.path === '/rest/api/3/issue')
      .map((call) => {
        const fields = (call.body as { fields: { parent: { key: string }; labels: string[] } }).fields;
        return `${fields.labels[0]} under ${fields.parent.key}`;
      });
  return { fake, tracker, writer, created };
}
const PLATFORM: Record<string, string> = { 'CLAIM-12': 'android', 'CLAIM-13': 'ios' };
const task = (
  ref: string,
  under: string,
  repo: string | null = null,
  platform = PLATFORM[under] ?? 'ios',
) => ({
  ref,
  title: `Task ${ref}`,
  description: '',
  repo,
  under,
  platform,
});

describe('the setting', () => {
  test('each platform lists its repos, as owner/name or owner/*; its one repo counts among them', () => {
    const read = config().platformStories;
    expect(read?.platforms.ios?.repos).toEqual(['insurer/ios-app']);
    expect(read?.platforms.android?.repos).toEqual([]);
    expect(read && platformRepos(read)).toEqual({
      ios: ['insurer/ios-app'],
      android: ['insurer/android-app'],
      backend: ['insurer-services/*'],
    });
  });

  test.each([['insurer/ios-*'], ['*/ios-app'], ['https://example.com/insurer/ios-app'], ['insurer']])(
    'a repo pattern such as %s is refused',
    (pattern) => {
      const bad = { ios: { prefixes: ['[iOS]'], repos: [pattern] } };
      expect(
        JiraTrackerConfigSchema.safeParse({ ...base, platformStories: { platforms: bad } }).success,
      ).toBe(false);
    },
  );
});

describe('reading', () => {
  test('the stories of a slice are answered with their platforms and the repos each platform has', async () => {
    const { tracker } = make();
    expect(await tracker.storyPlatforms('CLAIM-12')).toEqual({
      stories: [
        { key: 'CLAIM-12', platform: 'android' },
        { key: 'CLAIM-13', platform: 'ios' },
      ],
      repos: { ios: ['insurer/ios-app'], android: ['insurer/android-app'], backend: ['insurer-services/*'] },
    });
    // A story on its own is no such slice, and neither is anything with the setting off.
    expect(await tracker.storyPlatforms('CLAIM-20')).toBeNull();
    expect(await make({ platformStories: undefined }).tracker.storyPlatforms('CLAIM-12')).toBeNull();
  });

  test('the tasks under every story of the slice are its tasks, each with its platform and the story it is under', async () => {
    const { tracker } = make();
    const { tasks } = await tracker.listTasks('CLAIM-12');
    expect(tasks.map((t) => [t.key, t.sliceKey, t.platform, t.under])).toEqual([
      ['CLAIM-12', 'CLAIM-12', 'android', undefined],
      ['CLAIM-13', 'CLAIM-12', 'ios', undefined],
      ['CLAIM-40', 'CLAIM-12', 'ios', 'CLAIM-13'],
      ['CLAIM-41', 'CLAIM-12', 'android', 'CLAIM-12'],
    ]);
  });

  test('a plain story, and every story with the setting off, reads exactly as before: no platform, no story', async () => {
    const plain = (await make().tracker.listTasks('CLAIM-20')).tasks;
    expect(plain).toHaveLength(1);
    expect(Object.keys(plain[0] ?? {}).sort()).toEqual([
      'blockers',
      'key',
      'repo',
      'sliceKey',
      'stage',
      'title',
      'url',
    ]);
    const off = (await make({ platformStories: undefined }).tracker.listTasks('CLAIM-13')).tasks;
    expect(off.map((t) => t.key)).toEqual(['CLAIM-40']);
    expect(Object.keys(off[0] ?? {}).sort()).toEqual([
      'blockers',
      'key',
      'repo',
      'sliceKey',
      'stage',
      'title',
      'url',
    ]);
  });
});

describe('creating tasks under the stories of a slice', () => {
  test('each task is created under the story named for it, and nothing else is written', async () => {
    const { writer, created } = make();
    const result = await writer.createTasksUnder(
      'CLAIM-12',
      [task('T1', 'CLAIM-13'), task('T2', 'CLAIM-12')],
      ACTOR,
    );
    expect(created()).toEqual(['rf-task-T1 under CLAIM-13', 'rf-task-T2 under CLAIM-12']);
    expect(result?.created.map((one) => [one.ref, one.under])).toEqual([
      ['T1', 'CLAIM-13'],
      ['T2', 'CLAIM-12'],
    ]);
    expect(result?.failed).toEqual([]);
  });

  test('asked twice, nothing is created twice, also when the second asking names another story and search lags', async () => {
    const { writer, created } = make({}, { searchLag: true });
    const first = await writer.createTasksUnder('CLAIM-12', [task('T1', 'CLAIM-13')], ACTOR);
    const again = await writer.createTasksUnder(
      'CLAIM-12',
      [task('T1', 'CLAIM-12'), task('T2', 'CLAIM-12')],
      ACTOR,
    );
    expect(created()).toEqual(['rf-task-T1 under CLAIM-13', 'rf-task-T2 under CLAIM-12']);
    expect(again?.existing).toEqual([
      { ref: 'T1', key: first?.created[0]?.key, under: 'CLAIM-13', platform: 'ios' },
    ]);
    expect(again?.created.map((one) => one.ref)).toEqual(['T2']);
  });

  test('a story that is not one of the slice’s is refused before anything is created', async () => {
    const { writer, created } = make();
    await expect(
      writer.createTasksUnder('CLAIM-12', [task('T1', 'CLAIM-13'), task('T2', 'CLAIM-20')], ACTOR),
    ).rejects.toMatchObject({ code: 'not_a_story', story: 'CLAIM-20' });
    expect(created()).toEqual([]);
  });

  test('a story on its own, and a slice asked for by a story it is not shown under, get nothing this way', async () => {
    const { writer, created } = make();
    await expect(writer.createTasksUnder('CLAIM-20', [task('T1', 'CLAIM-20')], ACTOR)).rejects.toMatchObject({
      code: 'grouping_changed',
    });
    await expect(writer.createTasksUnder('CLAIM-13', [task('T1', 'CLAIM-13')], ACTOR)).rejects.toMatchObject({
      code: 'grouping_changed',
      slice: 'CLAIM-12',
    });
    expect(created()).toEqual([]);
  });

  test('when Jira fails part of the way, it says which were created and which were not, and the next asking makes the rest', async () => {
    const { fake, writer, created } = make();
    let posts = 0;
    fake.failWhen(
      (call) => call.method === 'POST' && call.path === '/rest/api/3/issue' && ++posts === 2,
      503,
    );
    const wanted = [task('T1', 'CLAIM-13'), task('T2', 'CLAIM-12'), task('T3', 'CLAIM-12')];
    const result = await writer.createTasksUnder('CLAIM-12', wanted, ACTOR);
    expect(result?.created.map((one) => one.ref)).toEqual(['T1']);
    expect(result?.failed).toEqual(['T2', 'T3']);
    fake.failWhen(() => false, 503);
    const again = await writer.createTasksUnder('CLAIM-12', wanted, ACTOR);
    expect(again?.existing.map((one) => one.ref)).toEqual(['T1']);
    expect(again?.created.map((one) => one.ref)).toEqual(['T2', 'T3']);
    expect(created().filter((one) => one.startsWith('rf-task-T1'))).toHaveLength(1);
  });

  test('a story whose platform is no longer the one the task was placed for is refused, by a reading made at the write, and nothing is created', async () => {
    const { fake, tracker, writer, created } = make();
    // The page is read: the reading of the stories is now held for some seconds.
    expect((await tracker.storyPlatforms('CLAIM-12'))?.stories).toEqual([
      { key: 'CLAIM-12', platform: 'android' },
      { key: 'CLAIM-13', platform: 'ios' },
    ]);
    // Within those seconds the two stories swap platforms in Jira.
    (fake.issue('CLAIM-12') as JiraIssue).fields.summary = '[iOS] Status polling';
    (fake.issue('CLAIM-13') as JiraIssue).fields.summary = '[And] Status polling';
    await expect(
      writer.createTasksUnder('CLAIM-12', [task('T1', 'CLAIM-13', 'insurer/ios-app', 'ios')], ACTOR),
    ).rejects.toMatchObject({ code: 'story_platform_changed', story: 'CLAIM-13' });
    expect(created()).toEqual([]);
    // Placed for what the stories are now, it is created, and the answer says the platform as read at the write.
    const result = await writer.createTasksUnder(
      'CLAIM-12',
      [task('T1', 'CLAIM-12', 'insurer/ios-app', 'ios')],
      ACTOR,
    );
    expect(result?.created).toEqual([
      { ref: 'T1', key: expect.any(String), under: 'CLAIM-12', platform: 'ios' },
    ]);
  });

  test('the plain way still refuses such a slice: nothing is created without a story named for each task', async () => {
    const { writer, created } = make();
    await expect(
      writer.createTasks('CLAIM-12', [{ ref: 'T1', title: 'x', description: '', repo: null }], ACTOR),
    ).rejects.toMatchObject({ code: 'grouped_tasks' });
    expect(created()).toEqual([]);
  });
});
