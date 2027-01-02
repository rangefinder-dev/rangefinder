import { sampleData } from '@rangefinder-dev/adapter-memory';
import { describe, expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
import { mappingFindings, taskLinkFinding, taskTieFindings } from './issue-type-check.js';
import { JiraTracker } from './jira-tracker.js';
import { JiraTrackerWriter } from './jira-tracker-writer.js';
import { fakeJira, singleProjectSeed } from './test-support/fake-jira.js';

const ACTOR = { id: 'u1', name: 'Ada', email: 'ada@example.com' } as never;
const credentials = { email: 'bot@example.com', token: 'tok-secret' };
const SLICE = 'CLAIM-1';

const config = (overrides: Record<string, unknown> = {}) =>
  JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap: { Backlog: 'backlog', 'To Do': 'ready', Done: 'released' },
    writes: { enabled: true },
    mapping: 'feature-link',
    ...overrides,
  });

const task = (ref: string) => ({
  ref,
  title: `Task ${ref}`,
  description: `What ${ref} changes.`,
  repo: null,
});

function make(overrides: Record<string, unknown> = {}, extraIssues: never[] = []) {
  const jira = fakeJira(singleProjectSeed(sampleData()), {
    tasksWithoutParent: true,
    typeNames: { feature: 'Epic', slice: 'Story', task: 'Task' },
    initialStatus: 'To Do',
    extraIssues,
  });
  const cfg = config(overrides);
  return {
    jira,
    writer: new JiraTrackerWriter(cfg, credentials, { fetch: jira.fetch }),
    tracker: new JiraTracker(cfg, credentials, { fetch: jira.fetch }),
  };
}

describe('feature-link: a task is tied to its slice by an issue link', () => {
  test('a created task is linked, not parented, and is read back under its slice', async () => {
    const { jira, writer, tracker } = make();
    const made = await writer.createTasks(SLICE, [task('T1'), task('T2')], ACTOR);
    expect(made?.created.map((one) => one.ref)).toEqual(['T1', 'T2']);
    const create = jira.calls.find((call) => call.method === 'POST' && call.path === '/rest/api/3/issue');
    expect(create?.body.fields.parent?.key).not.toBe(SLICE);
    const link = jira.calls.find((call) => call.path === '/rest/api/3/issueLink');
    expect(link?.body).toMatchObject({ type: { name: 'Relates' }, inwardIssue: { key: SLICE } });
    const read = await tracker.listTasks(SLICE);
    expect(read.tasks.map((one) => one.sliceKey)).toEqual([SLICE, SLICE]);
    expect(read.tasks.map((one) => one.title).sort()).toEqual(['Task T1', 'Task T2']);
  });

  test('asking again finds the tasks through the link and creates none twice', async () => {
    const { writer } = make();
    await writer.createTasks(SLICE, [task('T1')], ACTOR);
    const again = await writer.createTasks(SLICE, [task('T1'), task('T2')], ACTOR);
    expect(again?.existing.map((one) => one.ref)).toEqual(['T1']);
    expect(again?.created.map((one) => one.ref)).toEqual(['T2']);
  });

  test('tasks are read per slice, so another slice shows none of them', async () => {
    const { writer, tracker } = make();
    await writer.createTasks(SLICE, [task('T1')], ACTOR);
    const other = await tracker.listTasksFor(['CLAIM-2']);
    expect(other.tasks).toEqual([]);
  });

  test('the link type is the one taskLink names, and only that one counts', async () => {
    const { jira, writer, tracker } = make({ taskLink: 'Implements' });
    await writer.createTasks(SLICE, [task('T1')], ACTOR);
    expect(jira.calls.find((call) => call.path === '/rest/api/3/issueLink')?.body.type).toEqual({
      name: 'Implements',
    });
    expect((await tracker.listTasks(SLICE)).tasks).toHaveLength(1);
    const wrong = new JiraTracker(config({ taskLink: 'Blocks' }), credentials, { fetch: jira.fetch });
    expect((await wrong.listTasks(SLICE)).tasks).toEqual([]);
  });

  test('taskLink is refused under any other mapping', () => {
    expect(() => config({ mapping: 'slice-epic', taskLink: 'Relates' })).toThrow(/feature-link/);
  });
});

describe('feature-link: what the Setup check says', () => {
  const types = [
    { name: 'Epic', subtask: false, level: 1 },
    { name: 'Story', subtask: false, level: 0 },
    { name: 'Task', subtask: false, level: 0 },
    { name: 'Sub-task', subtask: true, level: -1 },
  ];
  test('a sub-task as the task type is a problem, a standard type is not', () => {
    expect(mappingFindings(config(), types)).toEqual([]);
    const found = mappingFindings(config({ issueTypes: { task: 'Sub-task' } }), types);
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toMatch(/sub-task must have a parent/);
  });

  test('a missing link type is a problem that names the setting', () => {
    expect(taskLinkFinding(config(), ['Blocks', 'relates'])).toBeNull();
    expect(taskLinkFinding(config(), ['Blocks'])?.fix).toMatch(/tracker\.taskLink/);
    expect(taskLinkFinding(config({ mapping: 'slice-epic' }), [])).toBeNull();
  });
});

describe('feature-link: the feature epic is the task parent, and the check finds loose tasks', () => {
  test('a new task has its slice feature as its Jira parent', async () => {
    const { jira, writer } = make();
    await writer.createTasks(SLICE, [task('T1')], ACTOR);
    const create = jira.calls.find((call) => call.method === 'POST' && call.path === '/rest/api/3/issue');
    expect(create?.body.fields.parent?.key).toMatch(/^CLAIM-\d+$/);
    expect(create?.body.fields.parent?.key).not.toBe(SLICE);
  });

  test('a task made with its link is fine; a task of ours with no slice link is reported', async () => {
    const loose = {
      key: 'CLAIM-900',
      fields: {
        summary: 'Loose',
        issuetype: { name: 'Task' },
        status: { name: 'To Do' },
        labels: ['rf-task-LOOSE'],
      },
    } as never;
    const { writer, tracker } = make({}, [loose]);
    await writer.createTasks(SLICE, [task('T1')], ACTOR);
    expect(await tracker.taskLinkProblems()).toEqual({ unlinked: ['CLAIM-900'], several: [] });
  });

  test('the findings name the tasks and the setting', () => {
    const found = taskTieFindings(config(), { unlinked: ['CLAIM-9'], several: ['CLAIM-10'] });
    expect(found).toHaveLength(2);
    expect(found[0]?.message).toMatch(/CLAIM-9/);
    expect(found[1]?.message).toMatch(/more than one slice/);
    expect(taskTieFindings(config({ mapping: 'slice-epic' }), { unlinked: ['X-1'], several: [] })).toEqual(
      [],
    );
  });
});
