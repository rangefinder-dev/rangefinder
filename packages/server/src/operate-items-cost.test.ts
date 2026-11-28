import { fileURLToPath } from 'node:url';
import { JiraTracker, JiraTrackerConfigSchema, JiraTrackerWriter } from '@rangefinder-dev/adapter-jira';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
// The stand-in for Jira is the adapter's own test support, which no package exports.
import {
  fakeJira,
  type JiraIssue,
  STAGE_TO_STATUS,
  TEAM_FIELD,
} from '../../adapter-jira/src/test-support/fake-jira.js';
import { createApp } from './app.js';

// What incidents and toil cost Jira: each page and list, pinned as a number of requests.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const NOW = new Date('2026-11-23T00:00:00.000Z');

const item = (
  key: string,
  type: string,
  stage: keyof typeof STAGE_TO_STATUS,
  extra: Record<string, unknown> = {},
): JiraIssue => ({
  key,
  fields: {
    summary: `Ticket ${key}`,
    issuetype: { name: type, subtask: false },
    status: { name: STAGE_TO_STATUS[stage] },
    created: '2026-11-01T10:00:00.000+0000',
    updated: '2026-11-20T10:00:00.000+0000',
    labels: [],
    [TEAM_FIELD]: { name: 'claims' },
    ...extra,
  },
});

export function itemsOver(issues: JiraIssue[], options: { modules?: Record<string, unknown> } = {}) {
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
      tasks: [],
    } as never,
    { pageSize: 100, extraIssues: issues, now: () => NOW.getTime() },
  );
  const jiraConfig = JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap: Object.fromEntries(Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage])),
    owningTeamField: TEAM_FIELD,
    incidents: { issueType: 'Incident' },
    toil: { issueType: 'Toil' },
    writes: { enabled: true },
  });
  const credentials = { email: 'bot@example.com', token: 'tok' };
  const now = () => NOW.getTime();
  const tracker = new JiraTracker(jiraConfig, credentials, { fetch: jira.fetch, now });
  const base = loadConfig(DEMO);
  const composed = compose(
    RangefinderConfigSchema.parse({
      ...base,
      modules: { ...base.modules, operate: true, ...options.modules },
    }),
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
    expect(res.status, path).toBe(200);
    return res.json();
  };
  /** How many requests one call makes of Jira. */
  const cost = async (work: () => Promise<unknown>): Promise<number> => {
    const before = jira.calls.length;
    await work();
    return jira.calls.length - before;
  };
  return { jira, get, post, cost, deps };
}

test('the incident page costs Jira 2 requests: the incident, and one listing of its comments (and once, who the account is)', async () => {
  const { get, post, cost } = itemsOver([item('CLAIM-900', 'Incident', 'closed')]);
  // The first view also asks once who the account is, as every reading of our own notes does.
  expect(await cost(() => get('/api/incidents/CLAIM-900'))).toBe(3);
  expect(await cost(() => get('/api/incidents/CLAIM-900'))).toBe(2);
  await post('/api/incidents/CLAIM-900/left-behind', { kind: 'alert', value: 'Queue depth' });
  // With a note there it costs the same.
  expect(await cost(() => get('/api/incidents/CLAIM-900'))).toBe(2);
});
