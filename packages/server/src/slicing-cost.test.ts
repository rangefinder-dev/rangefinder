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

function over(building: number, waiting: number) {
  const stages = [
    ...Array.from({ length: building }, () => 'in-build' as const),
    ...Array.from({ length: waiting }, () => 'committed' as const),
  ];
  const jira = fakeJira(
    {
      features: [],
      slices: stages.map((stage, n) => ({
        key: `CLAIM-${n + 1}`,
        title: `Claims, slice ${n + 1}: outcome ${n + 1}`,
        stage,
        featureKey: null,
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
  const composed = compose(RangefinderConfigSchema.parse(loadConfig(DEMO)), {});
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
