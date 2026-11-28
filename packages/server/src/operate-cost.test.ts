import { fileURLToPath } from 'node:url';
import { JiraTracker, JiraTrackerConfigSchema } from '@rangefinder-dev/adapter-jira';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import type { Stage } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
// The stand-in for Jira is the adapter's own test support, which no package exports.
import { fakeJira, STAGE_TO_STATUS, TEAM_FIELD } from '../../adapter-jira/src/test-support/fake-jira.js';
import { createApp } from './app.js';

// What Operate costs Jira: each new page and list, pinned as a number of requests.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const NOW = new Date('2026-11-23T00:00:00.000Z');

export function operateOver(
  count: number,
  options: { stage?: Stage; config?: Record<string, unknown>; tracker?: Record<string, unknown> } = {},
) {
  const jira = fakeJira(
    {
      features: [],
      slices: Array.from({ length: count }, (_, n) => ({
        key: `CLAIM-${n + 1}`,
        title: `Slice ${n + 1}`,
        stage: options.stage ?? ('ready-for-release' as const),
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
      ...options.tracker,
    }),
    { email: 'bot@example.com', token: 'tok' },
    { fetch: jira.fetch },
  );
  const base = loadConfig(DEMO);
  const composed = compose(
    RangefinderConfigSchema.parse({
      ...base,
      modules: { ...base.modules, release: true, specify: true },
      ...options.config,
    }),
    {},
  );
  const deps: Deps = { ...composed, tracker, trackerWriter: null, clock: { now: () => NOW } };
  const app = createApp(deps, { logError: () => undefined });
  const get = async (path: string) => {
    const res = await app.request(path);
    expect(res.status, path).toBe(200);
    return res.json();
  };
  return { jira, get, deps };
}

test.each([
  [2, 7],
  [50, 105],
])(
  'whether each slice of a release has health signals costs Jira one comment listing and one reading of the slice for each: %i slices, %i requests',
  async (slices, requests) => {
    const { jira, get } = operateOver(slices);
    const keys = Array.from({ length: slices }, (_, n) => `CLAIM-${n + 1}`).join(',');
    const said = (await get(`/api/release/health-signals?keys=${keys}`)) as { slices: unknown[] };
    expect(said.slices).toHaveLength(slices);
    const comments = jira.calls.filter((call) => call.path.includes('/comment'));
    // One listing of the specification's note for each slice, and never the decision log.
    expect(comments).toHaveLength(slices);
    expect(new Set(comments.map((call) => call.path.split('?')[0])).size).toBe(slices);
    expect(jira.calls.length).toBe(requests);
  },
);
