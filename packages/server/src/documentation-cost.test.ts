import { fileURLToPath } from 'node:url';
import { JiraTracker, JiraTrackerConfigSchema, JiraTrackerWriter } from '@rangefinder-dev/adapter-jira';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
// The stand-in for Jira is the adapter's own test support, which no package exports.
import { fakeJira, STAGE_TO_STATUS, TEAM_FIELD } from '../../adapter-jira/src/test-support/fake-jira.js';
import { createApp } from './app.js';

// What the notes of decision records and of link checks cost Jira, pinned as numbers of requests.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const NOW = new Date('2026-11-23T00:00:00.000Z');

export function world(slices = 1, over: Record<string, unknown> = {}) {
  const jira = fakeJira(
    {
      features: [{ key: 'CLAIM-900', title: 'Make a claim', url: null }],
      slices: Array.from({ length: slices }, (_, n) => ({
        key: `CLAIM-${n + 1}`,
        title: `Claims, slice ${n + 1}: outcome ${n + 1}`,
        stage: 'in-build' as const,
        featureKey: 'CLAIM-900',
        owningTeam: 'claims',
        intent: '',
        examples: [],
        blockers: [],
        updatedAt: '2026-11-20T10:00:00.000Z',
      })),
      tasks: [],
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
  const tracker = new JiraTracker(jiraConfig, credentials, { fetch: jira.fetch, now: () => NOW.getTime() });
  const base = loadConfig(DEMO);
  const composed = compose(
    RangefinderConfigSchema.parse({ ...base, modules: { ...base.modules, specify: true }, ...over }),
    {},
  );
  const deps: Deps = {
    ...composed,
    tracker,
    trackerWriter: new JiraTrackerWriter(jiraConfig, credentials, { fetch: jira.fetch }),
    trackerMoves: null,
    flags: null,
    releases: null,
    sourceControl: null,
    clock: { now: () => NOW },
  };
  const app = createApp(deps, { logError: () => undefined });
  const get = async (path: string) => {
    const res = await app.request(path);
    expect(res.status, path).toBe(200);
    return res.json();
  };
  const post = async (path: string, body: unknown) => {
    const res = await app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(res.status, `${path} ${JSON.stringify(body)}`).toBe(200);
    return res.json();
  };
  /** How many requests one call makes of Jira, with what the tracker holds of its notes dropped first. */
  const cost = async (work: () => Promise<unknown>): Promise<number> => {
    tracker.forget?.();
    const before = jira.calls.length;
    await work();
    return jira.calls.length - before;
  };
  return { jira, get, post, cost, deps };
}

const FEATURE = '/api/features/CLAIM-900/shape';
const ADR = 'https://wiki.example.com/adr/7';

test('a feature’s shape costs 3 requests whatever notes it holds: the feature, its ticket’s type, and ONE listing of its comments for its shape, what is recorded of its decision records and its link checks', async () => {
  const { get, post, cost } = world();
  await get(FEATURE);
  expect(await cost(() => get(FEATURE))).toBe(3);
  await post(FEATURE, { type: 'set-journey', url: 'https://wiki.example.com/journey' });
  await post(FEATURE, { type: 'add-decision-record', url: ADR });
  await post(FEATURE, { type: 'describe-decision-record', url: ADR, decidedOn: '2026-10-01' });
  await post('/api/features/CLAIM-900/link-checks', {
    type: 'record-link-check',
    url: ADR,
    checkedOn: '2026-11-01',
  });
  // With all three notes there it costs the same.
  expect(await cost(() => get(FEATURE))).toBe(3);
});

test('a slice’s shape page costs no request more for its link checks: they come from the listing of comments its shape note is read from', async () => {
  const { get, post, cost } = world();
  const SHAPE = '/api/slices/CLAIM-1/shape';
  await post(SHAPE, { type: 'set-link', what: 'design', url: 'https://design.example.com/a' });
  const before = await cost(() => get(SHAPE));
  await post('/api/slices/CLAIM-1/link-checks', {
    type: 'record-link-check',
    url: 'https://design.example.com/a',
    checkedOn: '2026-11-01',
  });
  expect(await cost(() => get(SHAPE))).toBe(before);
  // The slice (1), its notes in one listing (1), and its feature as above (3).
  expect(before).toBe(5);
});

test('the walk’s list of links costs one listing of comments for each slice in flight, at most 30, and 2 requests for each of their features, at most 10; with the number of days null it costs nothing', async () => {
  const walkCost = async (slices: number, over: Record<string, unknown> = {}) => {
    const { get, cost } = world(slices, over);
    await get('/api/board');
    return cost(() => get('/api/board'));
  };
  const off = { specify: { linksCheckedWithinDays: null } };
  const base = await walkCost(3, off);
  // Three slices of one feature: three listings, and the feature's ticket and its listing.
  expect((await walkCost(3)) - base).toBe(3 + 2);
  // Forty slices: thirty are looked at, and the feature once.
  expect((await walkCost(40)) - (await walkCost(40, off))).toBe(30 + 2);
});
