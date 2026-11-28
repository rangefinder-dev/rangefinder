import { fileURLToPath } from 'node:url';
import { JiraReleases, JiraTracker, JiraTrackerConfigSchema } from '@rangefinder-dev/adapter-jira';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import type { Stage } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
// The flags as they are kept on Jira: the adapter over the Jira tracker, as compose makes it.
import { RecordedFlags } from '../../adapter-flags-recorded/src/index.js';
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
  // One clock for the server and the adapters, which a test may move on.
  const clock = { ms: NOW.getTime() };
  const now = () => clock.ms;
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
  const jiraConfig = JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap: Object.fromEntries(Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage])),
    owningTeamField: TEAM_FIELD,
    ...options.tracker,
  });
  const credentials = { email: 'bot@example.com', token: 'tok' };
  const tracker = new JiraTracker(jiraConfig, credentials, { fetch: jira.fetch, now });
  const base = loadConfig(DEMO);
  const composed = compose(
    RangefinderConfigSchema.parse({
      ...base,
      modules: { ...base.modules, release: true, specify: true, operate: true },
      ...options.config,
    }),
    {},
  );
  const deps: Deps = {
    ...composed,
    tracker,
    trackerWriter: null,
    // Everything Operate reads of Jira goes to the stand-in: the flags and the releases too.
    flags: new RecordedFlags(tracker, null),
    releases: new JiraReleases(jiraConfig, credentials, { darkLabel: 'dark', fetch: jira.fetch, now }),
    sourceControl: null,
    clock: { now: () => new Date(clock.ms) },
  };
  const app = createApp(deps, { logError: () => undefined });
  const get = async (path: string) => {
    const res = await app.request(path);
    expect(res.status, path).toBe(200);
    return res.json();
  };
  return { jira, get, deps, clock };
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

test.each([
  [2, 14, 2],
  [60, 54, 40],
])(
  'one view of "what changed recently" costs Jira the two lists of slices, the history, the versions, and one comment listing for each slice whose flag steps are read (at most 40): %i slices, %i requests',
  async (slices, requests, flagsRead) => {
    const { jira, get } = operateOver(slices, { stage: 'in-testing' });
    const said = (await get('/api/changes?window=7d')) as { notes: string[] };
    const comments = jira.calls.filter((call) => call.path.includes('/comment'));
    expect(comments).toHaveLength(flagsRead);
    expect(new Set(comments.map((call) => call.path.split('?')[0])).size).toBe(flagsRead);
    expect(jira.calls.length).toBe(requests);
    // Past the bound it says how many were not read.
    expect(said.notes.some((note) => note.includes('20 were not read'))).toBe(slices > 40);
  },
);

test('the history is held for up to five minutes: the answer says when its oldest reading was made and how long the history may be held, and asking afresh (Refresh) reads it again', async () => {
  const { jira, get, clock } = operateOver(2, { stage: 'in-testing' });
  type Said = { generatedAt: string; oldestReadingAt: string; historyHeldMinutes: number | null };
  const first = (await get('/api/changes?window=7d')) as Said;
  expect(first.oldestReadingAt).toBe(first.generatedAt);
  expect(first.historyHeldMinutes).toBe(5);
  const changelogs = () => jira.calls.filter((call) => call.path.includes('changelog')).length;
  const read = changelogs();
  expect(read).toBeGreaterThan(0);
  clock.ms += 3 * 60_000;
  const second = (await get('/api/changes?window=7d')) as Said;
  // Held: nothing more was asked of Jira's history, and the answer says how old that reading is.
  expect(changelogs()).toBe(read);
  expect(second.generatedAt).toBe(new Date(clock.ms).toISOString());
  expect(second.oldestReadingAt).toBe(first.generatedAt);
  const fresh = (await get('/api/changes?window=7d&fresh=1')) as Said;
  expect(changelogs()).toBeGreaterThan(read);
  expect(fresh.oldestReadingAt).toBe(fresh.generatedAt);
});
