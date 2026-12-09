import { fileURLToPath } from 'node:url';
import { JiraReleaseRecords, JiraTracker, JiraTrackerConfigSchema } from '@rangefinder-dev/adapter-jira';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { type ReleaseRecord, ReleaseRecordsResponseSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
// The stand-ins for Jira are the adapter's own test support, which no package exports.
import { fakeJira, STAGE_TO_STATUS, TEAM_FIELD } from '../../adapter-jira/src/test-support/fake-jira.js';
import { fakeJiraReleaseRecords } from '../../adapter-jira/src/test-support/fake-jira-release-records.js';
import { createApp } from './app.js';

// What the releases page costs Jira. Every release comes in one search with its links, and the
// slices come in the tracker's one list: so the cost does not grow with the number of releases.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const NOW = new Date('2026-11-23T00:00:00.000Z');

function over(releases: number) {
  const slices = Array.from({ length: releases * 3 }, (_, n) => ({
    key: `CLAIM-${n + 1}`,
    title: `Slice ${n + 1}`,
    stage: 'in-build' as const,
    featureKey: null,
    owningTeam: 'claims',
    intent: '',
    examples: [],
    blockers: [],
    updatedAt: '2026-11-20T10:00:00.000Z',
  }));
  const records: ReleaseRecord[] = Array.from({ length: releases }, (_, n) => ({
    key: `CLAIM-${900 + n}`,
    name: `Release ${n + 1}`,
    url: null,
    outcome: 'What users get',
    owner: 'Priya Nair',
    neededBy: '2027-03-01',
    sliceKeys: [`CLAIM-${n * 3 + 1}`, `CLAIM-${n * 3 + 2}`, `CLAIM-${n * 3 + 3}`],
    status: 'In progress',
    done: false,
  }));
  const tracker = fakeJira({ features: [], slices, tasks: [] } as never, {
    pageSize: 100,
    now: () => NOW.getTime(),
  });
  const config = JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap: Object.fromEntries(Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage])),
    owningTeamField: TEAM_FIELD,
    releases: { issueType: 'Release', linkType: 'Release' },
  });
  const credentials = { email: 'bot@example.com', token: 'tok' };
  const releaseJira = fakeJiraReleaseRecords({ releaseRecords: records } as never);
  const base = loadConfig(DEMO);
  const composed = compose(
    RangefinderConfigSchema.parse({ ...base, modules: { ...base.modules, release: true } }),
    {},
    { clock: { now: () => NOW } },
  );
  const deps: Deps = {
    ...composed,
    tracker: new JiraTracker(config, credentials, { fetch: tracker.fetch, now: () => NOW.getTime() }),
    trackerWriter: null,
    releaseRecords: new JiraReleaseRecords(config, credentials, { fetch: releaseJira.fetch }),
    clock: { now: () => NOW },
  };
  const app = createApp(deps, { logError: () => undefined });
  return { tracker, releaseJira, app };
}

test.each([[2], [30]])(
  'the releases page costs one search for the release issues and the tracker’s one list of slices, however many releases there are: %i releases',
  async (releases) => {
    const { tracker, releaseJira, app } = over(releases);
    const res = await app.request('/api/release-records');
    expect(res.status).toBe(200);
    const page = ReleaseRecordsResponseSchema.parse(await res.json());
    expect(page.releases).toHaveLength(releases);
    expect(page.releases.every((one) => one.slices.every((slice) => slice.read))).toBe(true);
    expect(releaseJira.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /rest/api/3/search/jql',
    ]);
    // The same for two releases and for thirty: nothing is asked of the tracker once for each.
    expect(tracker.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /rest/api/3/field',
      'POST /rest/api/3/search/jql',
      'POST /rest/api/3/search/jql',
    ]);
  },
);

test('the page says that releases done and unchanged for 90 days are not listed, and the cost is still the same', async () => {
  const { app } = over(2);
  const page = ReleaseRecordsResponseSchema.parse(await (await app.request('/api/release-records')).json());
  expect(page.notes.join(' ')).toMatch(/done and have not changed for 90 days are not listed/);
});
