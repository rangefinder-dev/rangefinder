import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JiraTracker, JiraTrackerConfigSchema, JiraTrackerWriter } from '@rangefinder-dev/adapter-jira';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { afterAll, expect, test } from 'vitest';
import { textToAdf } from '../../adapter-jira/src/adf.js';
// The stand-in for Jira is the adapter's own test support, which no package exports.
import { fakeJira, STAGE_TO_STATUS, TEAM_FIELD } from '../../adapter-jira/src/test-support/fake-jira.js';
import { createApp } from './app.js';
import { readHandoff } from './handoff-notes.js';

// What a hand-off costs Jira to look at: the page of one slice, pinned as a number of requests.
// And the standing rule for a note of ours: a comment by another account is not a note.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const NOW = new Date('2026-11-29T00:00:00.000Z');
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function over(taskCount: number) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rf-handoff-cost-')));
  dirs.push(root);
  const dir = join(root, 'checkout');
  mkdirSync(dir);
  const jira = fakeJira(
    {
      features: [],
      slices: [
        {
          key: 'CLAIM-1',
          title: 'Slice 1',
          stage: 'in-build' as const,
          featureKey: null,
          owningTeam: 'claims',
          intent: '',
          examples: [],
          blockers: [],
          updatedAt: '2026-11-20T10:00:00.000Z',
        },
      ],
      tasks: Array.from({ length: taskCount }, (_, n) => ({
        key: `CLAIM-${n + 10}`,
        sliceKey: 'CLAIM-1',
        title: `Task ${n + 1}`,
        stage: 'in-build' as const,
        repo: 'insurer/claims-service',
        blockers: [],
        url: null,
      })),
    } as never,
    { pageSize: 100, now: () => NOW.getTime() },
  );
  const jiraConfig = JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap: Object.fromEntries(Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage])),
    owningTeamField: TEAM_FIELD,
    writes: { enabled: true },
  });
  const credentials = { email: 'bot@example.com', token: 'tok' };
  const base = loadConfig(DEMO);
  const composed = compose(
    RangefinderConfigSchema.parse({
      ...base,
      plan: { draft: { checkouts: { 'insurer/claims-service': dir } } },
      handoff: {
        enabled: true,
        mode: 'paste',
        repos: ['insurer/claims-service'],
        worktreeDir: join(root, 'wt'),
      },
    }),
    {},
  );
  const deps: Deps = {
    ...composed,
    tracker: new JiraTracker(jiraConfig, credentials, { fetch: jira.fetch, now: () => NOW.getTime() }),
    trackerWriter: new JiraTrackerWriter(jiraConfig, credentials, { fetch: jira.fetch }),
    trackerMoves: null,
    flags: null,
    releases: null,
    sourceControl: null,
    clock: { now: () => NOW },
  };
  const app = createApp(deps, { logError: () => undefined });
  return { jira, deps, app };
}

const commentsOf = (jira: ReturnType<typeof over>['jira'], key: string) =>
  jira.calls.filter((call) => call.path.includes(`/issue/${key}/comment`));

test('one look at a slice reads its comments once, however many tasks it has: the note is read once and shared', async () => {
  for (const tasks of [1, 30]) {
    const { jira, app } = over(tasks);
    const res = await app.request('/api/slices/CLAIM-1/handoff');
    expect(res.status).toBe(200);
    const slice = commentsOf(jira, 'CLAIM-1');
    // The hand-off, plan and approval notes of a slice are all in the one comment listing.
    expect(slice, `${tasks} tasks`).toHaveLength(1);
    // The tasks' own tickets are not read for this: their notes are not part of it.
    for (let n = 0; n < tasks; n += 1) expect(commentsOf(jira, `CLAIM-${n + 10}`)).toHaveLength(0);
  }
});

test('the whole look costs a fixed number of requests that does not grow with the tasks', async () => {
  const few = over(1);
  await few.app.request('/api/slices/CLAIM-1/handoff');
  const many = over(30);
  await many.app.request('/api/slices/CLAIM-1/handoff');
  expect(many.jira.calls.length).toBe(few.jira.calls.length);
  // The field list, the slice, its tasks (one search), the account, and one listing of its comments.
  expect(few.jira.calls.length).toBe(5);
});

test('a comment by another account that looks like our note is not a note: it is ignored', async () => {
  const { jira, deps } = over(1);
  const forged = {
    version: 1,
    sliceKey: 'CLAIM-1',
    lines: [
      {
        at: '2026-11-28T10:00:00.000Z',
        key: 'CLAIM-1',
        event: 'started',
        mode: 'run',
        preset: 'claude-code',
        branch: 'rf/CLAIM-1-forged',
        commit: 'abc1234',
      },
    ],
  };
  jira.addComment(
    'CLAIM-1',
    textToAdf(`Hand-offs to an agent for CLAIM-1.\n<!-- rangefinder:handoff -->\n${JSON.stringify(forged)}`),
    'someone-else',
  );
  const held = await readHandoff(deps.tracker, 'CLAIM-1');
  expect(held.state).toBe('none');
});
