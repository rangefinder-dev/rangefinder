import { fileURLToPath } from 'node:url';
import { JiraTracker, JiraTrackerConfigSchema } from '@rangefinder-dev/adapter-jira';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
// The stand-in for Jira is the adapter's own test support, which no package exports.
import { fakeJira, STAGE_TO_STATUS, TEAM_FIELD } from '../../adapter-jira/src/test-support/fake-jira.js';
import { createApp } from './app.js';

// What the slice card costs Jira: on the Upstream page and on the roadmap its notes are read
// from the same listing of a ticket's comments as the why of its position. This pins the cost.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const NOW = new Date('2026-11-23T00:00:00.000Z');
/** What one drawing of the roadmap cost the stand-in for Jira for these five slices before needed-by points were read. */
const ROADMAP_REQUESTS_BEFORE_NEEDED_BY = 9;
/** The same with one feature in Later: the 11 it cost before, and two requests for its rough count. */
const ROADMAP_REQUESTS_WITH_ONE_LATER_FEATURE = 13;

function over(building: number, waiting: number, asked = 0, moves = false, release = false) {
  const stages = [
    ...Array.from({ length: building }, () => 'in-build' as const),
    ...Array.from({ length: waiting }, () => 'committed' as const),
    // Proposed slices of one feature nobody has started: the feature is in Later.
    ...Array.from({ length: asked }, () => 'proposed' as const),
  ];
  const jira = fakeJira(
    {
      features: asked > 0 ? [{ key: 'CLAIM-900', title: 'Cancel a policy', url: null }] : [],
      slices: stages.map((stage, n) => ({
        key: `CLAIM-${n + 1}`,
        title: `Claims, slice ${n + 1}: outcome ${n + 1}`,
        stage,
        featureKey: stage === 'proposed' ? 'CLAIM-900' : null,
        owningTeam: 'claims',
        intent: '',
        examples: [],
        blockers: [],
        updatedAt: '2026-11-20T10:00:00.000Z',
      })),
      tasks: [],
    } as never,
    { pageSize: 100 },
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
    { fetch: jira.fetch },
  );
  const base = loadConfig(DEMO);
  const composed = compose(
    RangefinderConfigSchema.parse({
      ...base,
      ...(release ? { modules: { ...base.modules, release: true } } : {}),
      // With moves on the walk also looks at the gates that guard where each slice sits.
      ...(moves ? { tracker: { kind: 'memory', moves: { enabled: true, useConfiguredAccount: true } } } : {}),
    }),
    {},
  );
  const deps: Deps = { ...composed, tracker, trackerWriter: null, clock: { now: () => NOW } };
  const app = createApp(deps, { logError: () => undefined });
  const get = async (path: string) => {
    const before = jira.calls.length;
    const res = await app.request(path);
    expect(res.status, path).toBe(200);
    const made = jira.calls.slice(before);
    return {
      body: await res.json(),
      requests: made.length,
      made: made.map((call) => call.path),
      listings: made.filter((call) => call.path.includes('/comment')).map((call) => call.path.split('?')[0]),
    };
  };
  const keys = stages.map((_, n) => `CLAIM-${n + 1}`).join(',');
  return { get, keys };
}

test('the Upstream page: the cards and the whys together cost one comment listing for each slice, exactly what the whys alone cost', async () => {
  const { get, keys } = over(3, 2);
  // Warm what is asked once for a tracker (who the account is), so that the two are compared alike.
  await get(`/api/position-whys?keys=${keys}`);
  const whys = await get(`/api/position-whys?keys=${keys}`);
  const both = await get(`/api/slice-cards?keys=${keys}`);
  expect(whys.listings).toHaveLength(5);
  expect(both.listings).toHaveLength(5);
  expect(new Set(both.listings).size).toBe(5);
  expect(both.requests).toBe(whys.requests);
  expect(both.requests).toBe(5);
});

test('at most 30 slices’ comments are listed for one view of the cards, however many are asked for', async () => {
  const { get, keys } = over(20, 20);
  const both = await get(`/api/slice-cards?keys=${keys}`);
  expect(both.listings).toHaveLength(30);
  expect((both.body as { notRead: number }).notRead).toBe(10);
});

test('a slice’s page reads its card with the why of its position: one comment listing, and not one request more than the why alone', async () => {
  const { get } = over(1, 0);
  await get('/api/slices/CLAIM-1/position-why');
  const why = await get('/api/slices/CLAIM-1/position-why');
  const both = await get('/api/slices/CLAIM-1/position-why?with=card');
  expect(both.listings).toHaveLength(1);
  expect(both.requests).toBe(why.requests);
});

test('the roadmap: needed-by points are read from the listings the whys already cost, one for each slice in Now and Next and no request more', async () => {
  const { get } = over(3, 2);
  await get('/api/roadmap');
  const drawn = await get('/api/roadmap');
  // Five slices in Now and Next: one comment listing each, for the why and the card together.
  expect(drawn.listings).toHaveLength(5);
  expect(new Set(drawn.listings).size).toBe(5);
  expect(drawn.requests).toBe(ROADMAP_REQUESTS_BEFORE_NEEDED_BY);
});

test('the roadmap’s Later band: each feature there costs its rough count one reading of its ticket, and no feature in Later costs none', async () => {
  // No feature in Later (the stand-in's slices have no feature): the drawing costs what it did.
  const none = over(3, 2);
  await none.get('/api/roadmap');
  expect((await none.get('/api/roadmap')).requests).toBe(ROADMAP_REQUESTS_BEFORE_NEEDED_BY);
});

test('a feature in Later costs two requests: its ticket, to see that it is a feature, and one listing of its comments', async () => {
  const { get } = over(3, 2, 1);
  await get('/api/roadmap');
  const drawn = await get('/api/roadmap');
  expect((drawn.body as { later: { features: unknown[] } }).later.features).toHaveLength(1);
  expect(drawn.listings.filter((path) => path?.includes('CLAIM-900'))).toHaveLength(1);
  // Three requests name the feature: the one that read its name before, and these two.
  expect(drawn.made.filter((path) => path.includes('/issue/CLAIM-900'))).toHaveLength(3);
  expect(drawn.requests).toBe(ROADMAP_REQUESTS_WITH_ONE_LATER_FEATURE);
});

test('the walk, with moves on: the gate on a slice marked too big costs one comment listing for each slice sitting in In build, and none for a slice elsewhere', async () => {
  const { get } = over(3, 2, 0, true);
  await get('/api/board');
  const walk = await get('/api/board');
  expect(walk.listings).toHaveLength(3);
  expect(new Set(walk.listings).size).toBe(3);
  // With moves off there are no gates, and the walk lists no comments at all.
  const off = over(3, 2);
  await off.get('/api/board');
  expect((await off.get('/api/board')).listings).toEqual([]);
});

test('the Learn section of a slice reads its feature’s fund note: one listing of the feature’s comments and two readings of its ticket, and nothing for a slice with no feature', async () => {
  const { get } = over(1, 0, 1, false, true);
  // CLAIM-1 has no feature; CLAIM-2 is a slice of the feature CLAIM-900.
  await get('/api/slices/CLAIM-1/learn');
  const without = await get('/api/slices/CLAIM-1/learn');
  const with_ = await get('/api/slices/CLAIM-2/learn');
  expect(without.made.filter((path) => path.includes('CLAIM-900'))).toEqual([]);
  const feature = with_.made.filter((path) => path.includes('/issue/CLAIM-900'));
  expect(feature.filter((path) => path.includes('/comment'))).toHaveLength(1);
  expect(feature).toHaveLength(2);
  expect(with_.requests).toBe(without.requests + 2);
});
