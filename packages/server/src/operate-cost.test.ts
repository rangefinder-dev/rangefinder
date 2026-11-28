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

/** A release the stand-in for Jira holds the slices of: the release itself is named here, its tickets read there. */
function releaseOf(slices: number, specify: boolean) {
  const base = loadConfig(DEMO);
  const made = operateOver(slices, {
    config: { modules: { ...base.modules, release: true, specify, operate: true } },
  });
  const version = { id: 'rel-1', name: '2026.11', released: false, releaseDate: null, description: '' };
  const deps: Deps = {
    ...made.deps,
    releases: {
      darkLabel: 'dark',
      listVersions: async () => ({ versions: [version], notes: [] }),
      listTickets: async () => ({
        version,
        tickets: Array.from({ length: slices }, (_, n) => ({
          key: `CLAIM-${n + 1}`,
          title: `Slice ${n + 1}`,
          kind: 'slice' as const,
          stage: 'ready-for-release' as const,
          parentKey: null,
          url: null,
        })),
        cut: false,
      }),
      darkAmong: async () => [],
    } as never,
  };
  const app = createApp(deps, { logError: () => undefined });
  const get = async (path: string) => {
    const res = await app.request(path);
    expect(res.status, path).toBe(200);
    return res.json();
  };
  return { jira: made.jira, get };
}

test.each([[2], [30], [35]])(
  "whether each slice of a release has health signals costs Jira nothing more than the release's page already does: the specification comes from the same listing of each slice's comments (%i slices)",
  async (slices) => {
    const plain = releaseOf(slices, false);
    await plain.get('/api/releases/rel-1');
    const without = plain.jira.calls.length;

    const { jira, get } = releaseOf(slices, true);
    await get('/api/releases/rel-1');
    // With Specify on the page's own reading costs what it did: no listing is made twice.
    expect(jira.calls.length).toBe(without);
    const said = (await get('/api/releases/rel-1/health-signals')) as {
      slices: Array<{ key: string; state: string }>;
      notLookedAt: number;
    };
    // The health list is the reading the page just made: nothing more is asked of Jira.
    expect(jira.calls.length).toBe(without);
    const read = Math.min(slices, 30);
    expect(said.slices).toHaveLength(read);
    expect(said.slices.every((slice) => slice.state === 'none')).toBe(true);
    // Past what a release's page reads in full, it says how many slices it did not look at.
    expect(said.notLookedAt).toBe(slices - read);
    const comments = jira.calls.filter((call) => call.path.includes('/comment'));
    expect(new Set(comments.map((call) => call.path.split('?')[0])).size).toBe(read);
    expect(comments).toHaveLength(read);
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

test.each([
  [2, 8],
  [30, 66],
])(
  "the gate answers are read from the listing a release's page and a slice's Proof section already make: the page costs what it did (%i slices, %i requests), and the Proof section too",
  async (slices, requests) => {
    const { jira, get } = releaseOf(slices, true);
    await get('/api/releases/rel-1');
    expect(jira.calls.length).toBe(requests);
    const before = jira.calls.length;
    await get('/api/slices/CLAIM-1/proof');
    expect(jira.calls.length - before).toBe(4);
    // As before gate answers: one listing serves its proof, its flag, its decisions and now its
    // gate answers; the other is the tester's two questions, which are read apart.
    expect(jira.calls.slice(before).filter((call) => call.path.includes('/CLAIM-1/comment')).length).toBe(2);
  },
);

// What the boards cost Jira with the top row, the open release defects and the four rows: pinned.
const boardRequests = async (path: string, tracker: Record<string, unknown> = {}) => {
  const world = operateOver(5, { tracker });
  const before = world.jira.calls.length;
  await world.get(path);
  return world.jira.calls.length - before;
};

test('the Team board costs Jira what it did where no incident is recognised, and two searches more (open, and closed lately) for each way of recognising one', async () => {
  const before = await boardRequests('/api/board/columns');
  // Pinned: the number itself, so a change to it is seen.
  expect(before).toBe(TEAM_BOARD_REQUESTS);
  const withDefects = await boardRequests('/api/board/columns', { defects: {} });
  expect(withDefects).toBe(before + 1);
  // Open incidents and those closed in the last 30 days are searched apart.
  expect(
    await boardRequests('/api/board/columns', { defects: {}, incidents: { issueType: 'Incident' } }),
  ).toBe(withDefects + 2);
  expect(
    await boardRequests('/api/board/columns', {
      defects: {},
      incidents: { issueType: 'Incident', label: 'incident' },
    }),
  ).toBe(withDefects + 4);
});

test('the Release board costs Jira what it did: the open release defects are found in the one reading of defects it already makes, and incidents add nothing', async () => {
  const before = await boardRequests('/api/release');
  expect(before).toBe(RELEASE_BOARD_REQUESTS);
  const withDefects = await boardRequests('/api/release', { defects: {} });
  expect(withDefects).toBe(before + 1);
  expect(await boardRequests('/api/release', { defects: {}, incidents: { issueType: 'Incident' } })).toBe(
    withDefects,
  );
  // The four rows come with the marks, from the flag readings they already made.
  const marks = await boardRequests('/api/release/marks', { defects: {} });
  expect(marks).toBe(RELEASE_MARKS_REQUESTS);
});

const TEAM_BOARD_REQUESTS = 3;
const RELEASE_BOARD_REQUESTS = 4;
const RELEASE_MARKS_REQUESTS = 5;

test('pinned: the replenishment view reads no note. 60 slices cost Jira what the lists cost and no more; counting what is shaped before Ready is asked for apart, and bounded', async () => {
  const world = operateOver(60, { stage: 'committed' });
  const before = world.jira.calls.length;
  await world.get('/api/replenishment');
  const made = world.jira.calls.slice(before);
  expect(made.filter((call) => call.path.includes('/comment'))).toHaveLength(0);
  expect(made).toHaveLength(REPLENISHMENT_REQUESTS);
  // Asked for (a box on the page): the specifications of at most 30 slices before Ready are read.
  const mark = world.jira.calls.length;
  const asked = (await world.get('/api/replenishment?shaped=1')) as { shapedRead?: boolean };
  expect(asked.shapedRead).toBe(true);
  const more = world.jira.calls.slice(mark);
  expect(more.filter((call) => call.path.includes('/comment')).length).toBeGreaterThan(0);
  expect(more.filter((call) => call.path.includes('/comment')).length).toBeLessThanOrEqual(30);
});

const REPLENISHMENT_REQUESTS = 3;
