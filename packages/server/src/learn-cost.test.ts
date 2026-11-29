import { fileURLToPath } from 'node:url';
import { JiraTracker, JiraTrackerConfigSchema } from '@rangefinder-dev/adapter-jira';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
// The stand-in for Jira is the adapter's own test support, which no package exports.
import { fakeJira, STAGE_TO_STATUS, TEAM_FIELD } from '../../adapter-jira/src/test-support/fake-jira.js';
import { createApp } from './app.js';

// What Learn costs Jira. The Upstream page shows "released and not decided" and "due for review"
// for the released slices: this pins how many requests one view of that makes.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const NOW = new Date('2026-11-23T00:00:00.000Z');

function over(released: number, moves = false) {
  const jira = fakeJira(
    {
      features: [],
      slices: Array.from({ length: released }, (_, n) => ({
        key: `CLAIM-${n + 1}`,
        title: `Released slice ${n + 1}`,
        stage: 'released' as const,
        featureKey: null,
        owningTeam: 'claims',
        intent: '',
        examples: [],
        blockers: [],
        updatedAt: '2026-11-20T10:00:00.000Z',
      })),
      tasks: [],
      // A page of Jira's own size: the paging of the list is not what is being counted here.
    } as never,
    { pageSize: 100, now: () => NOW.getTime() },
  );
  const tracker = new JiraTracker(
    JiraTrackerConfigSchema.parse({
      kind: 'jira',
      baseUrl: 'https://example.atlassian.net',
      projectKey: 'CLAIM',
      auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
      statusMap: Object.fromEntries(
        Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage]),
      ),
      owningTeamField: TEAM_FIELD,
    }),
    { email: 'bot@example.com', token: 'tok' },
    { fetch: jira.fetch, now: () => NOW.getTime() },
  );
  const base = loadConfig(DEMO);
  const composed = compose(
    RangefinderConfigSchema.parse({
      ...base,
      modules: { ...base.modules, release: true },
      // With moves on the walk also looks at the gates that guard Released and Closed.
      ...(moves ? { tracker: { kind: 'memory', moves: { enabled: true, useConfiguredAccount: true } } } : {}),
    }),
    {},
    { clock: { now: () => NOW } },
  );
  const deps: Deps = { ...composed, tracker, trackerWriter: null, clock: { now: () => NOW } };
  const app = createApp(deps, { logError: () => undefined });
  const get = async (path: string) => {
    const res = await app.request(path);
    expect(res.status, path).toBe(200);
    return res.json();
  };
  return { jira, get };
}

/** What the Upstream page asks of the server for Learn, as the page asks it. */
const UPSTREAM_LEARN = ['/api/learn/released'];

// Before this was pinned the page made two calls, each reading both notes of every slice apart:
// 17 requests for 2 slices and 253 for 60 (240 of them comment listings).
test.each([
  [2, 7],
  [60, 67],
])(
  'one view of the Upstream page costs Jira the list of released slices and one comment listing for each: %i slices, %i requests',
  async (released, requests) => {
    const { jira, get } = over(released);
    for (const path of UPSTREAM_LEARN) await get(path);
    expect(jira.calls.length).toBe(requests);
    // One comment listing for each slice serves both kinds of note.
    const comments = jira.calls.filter((call) => call.path.includes('/comment'));
    expect(comments).toHaveLength(released);
    expect(new Set(comments.map((call) => call.path.split('?')[0])).size).toBe(released);
  },
);

test('the two answers the page shows come from that one reading, and each route alone costs the same', async () => {
  const { jira, get } = over(2);
  const both = (await get('/api/learn/released')) as {
    undecided: { teams: unknown[] };
    due: { due: unknown[] };
  };
  expect(both.undecided.teams).toEqual([{ team: 'claims', notReached: 0, passed: 0, noDate: 2 }]);
  expect(both.due.due).toEqual([]);
  for (const path of ['/api/learn/undecided', '/api/learn/due']) {
    const before = jira.calls.length;
    await get(path);
    // The list (two searches) and one comment listing for each slice: nothing is read twice.
    expect(jira.calls.length - before, path).toBe(4);
  }
});

test('the walk reads each released slice’s comments once, for the gates and for released-and-not-decided together', async () => {
  const { jira, get } = over(3, true);
  const board = (await get('/api/board')) as {
    learn: { counts: { noDate: number } };
    gates: { sitting: unknown[] };
  };
  expect(board.learn.counts.noDate).toBe(3);
  expect(board.gates.sitting).toHaveLength(3);
  const listings = jira.calls
    .filter((call) => call.path.includes('/comment'))
    .map((call) => call.path.split('?')[0]);
  // Two listings for each slice and no more: one serves both Learn notes, for the gates and for
  // the count together; the other is of people's own gate comments, which are other notes.
  expect(listings).toHaveLength(6);
  expect(new Set(listings).size).toBe(3);
});
