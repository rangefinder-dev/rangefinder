import { fileURLToPath } from 'node:url';
import { JiraTracker, JiraTrackerConfigSchema } from '@rangefinder-dev/adapter-jira';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
// The stand-in for Jira is the adapter's own test support, which no package exports.
import { fakeJira, STAGE_TO_STATUS, TEAM_FIELD } from '../../adapter-jira/src/test-support/fake-jira.js';
import { createApp } from './app.js';

// What the Upstream board costs Jira, on the stand-in: pinned, so that a change to what it reads
// is seen here first.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const NOW = new Date('2026-11-23T00:00:00.000Z');

function board(extraFeatures = 0, sliced = 0) {
  const slice = (n: number, stage: string, featureKey: string | null, team = 'claims') => ({
    key: `CLAIM-${n}`,
    title: `Claims, slice ${n}: outcome ${n}`,
    stage,
    featureKey,
    owningTeam: team,
    intent: '',
    examples: [],
    blockers: [],
    updatedAt: '2026-11-20T10:00:00.000Z',
  });
  const jira = fakeJira(
    {
      features: [
        { key: 'CLAIM-900', title: 'Cancel a policy', url: null },
        { key: 'CLAIM-901', title: 'Renew a policy', url: null },
        ...Array.from({ length: extraFeatures }, (_, i) => ({
          key: `CLAIM-${1000 + i}`,
          title: `Feature ${i}`,
          url: null,
        })),
      ],
      slices: [
        slice(1, 'in-build', null),
        slice(2, 'committed', 'CLAIM-900'),
        slice(3, 'proposed', 'CLAIM-901'),
        slice(4, 'ready', null, 'sales'),
        // Slices in Sliced: each is a card of its own and names its feature, at no more cost.
        ...Array.from({ length: sliced }, (_, i) => slice(10 + i, 'sliced', 'CLAIM-900')),
      ],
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
    return { body: await res.json(), requests: made.length, made: made.map((call) => call.path) };
  };
  return { get };
}

/** What one drawing of the board costs the stand-in for Jira with two features: the three searches and one lookup of each feature, then one search for the open epics and one for the stories under them. */
const UPSTREAM_REQUESTS_WITH_TWO_FEATURES = 7;
/**
 * The same with 252 features, which is more than one query holds (PARENTS_PER_QUERY is 100): the
 * stories are asked for in three groups, and the lookups of a feature are still only of the
 * two the slices name: three requests more than with two features, and not one more for each.
 */
const UPSTREAM_REQUESTS_WITH_252_FEATURES = 10;

test('the Upstream board costs the stand-in for Jira seven requests with two features', async () => {
  const { get } = board();
  await get('/api/upstream');
  const drawn = await get('/api/upstream');
  expect(drawn.requests).toBe(UPSTREAM_REQUESTS_WITH_TWO_FEATURES);
  const searches = drawn.made.filter((path) => path === '/rest/api/3/search/jql');
  expect(searches).toHaveLength(5);
});

test('slices in Sliced, each a card that names its feature, cost the stand-in for Jira the same seven requests, and the feature has no card', async () => {
  const { get } = board(0, 3);
  await get('/api/upstream');
  const drawn = await get('/api/upstream');
  expect(drawn.requests).toBe(UPSTREAM_REQUESTS_WITH_TWO_FEATURES);
  const inSliced = drawn.body.cards.filter((card: { stage: string }) => card.stage === 'sliced');
  expect(inSliced.map((card: { key: string }) => card.key)).toEqual(['CLAIM-10', 'CLAIM-11', 'CLAIM-12']);
  expect(
    inSliced.every(
      (card: { feature: { title: string } | null }) => card.feature?.title === 'Cancel a policy',
    ),
  ).toBe(true);
  // CLAIM-900 has a slice in Sliced and one committed: it is sliced, and has no card.
  expect(drawn.body.features.map((card: { key: string }) => card.key)).toEqual(['CLAIM-901']);
});

test('with 252 features, more than one query holds, the stories are asked for in groups of 100 and the cost does not grow with each feature', async () => {
  const { get } = board(250);
  await get('/api/upstream');
  const drawn = await get('/api/upstream');
  expect(drawn.requests).toBe(UPSTREAM_REQUESTS_WITH_252_FEATURES);
  const searches = drawn.made.filter((path) => path === '/rest/api/3/search/jql');
  expect(searches).toHaveLength(8);
});
